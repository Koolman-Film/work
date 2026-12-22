'use server';

import Decimal from 'decimal.js';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { auditLog } from '@/lib/audit/log';
import { canActOnEmployeeBranches, getPermittedBranches } from '@/lib/auth/branch-scope';
import { requirePermission } from '@/lib/auth/check-permission';
import { prisma } from '@/lib/db/prisma';
import { getLeaveConfig } from '@/lib/leave/leave-config';
import { standardDayMinutes } from '@/lib/leave/units';
import { loadCutoffForEmployee } from '@/lib/payroll/cutoff-load';
import { periodContaining } from '@/lib/payroll/cutoff-rule';
import { lockPayrollMonth, withMonthLockRetry } from '@/lib/payroll/month-lock';
import {
  computeLegalOtAmount,
  computeOtAmount,
  hourlyWage,
  LEGAL_DAY_HOURS,
  type OtRateType,
} from './rate';

const BASE = '/admin/attendance/overtime';
const RATE_TYPES = ['Legal', 'PerHourAmount', 'Multiplier'] as const;

function backUrl(ym: string, error?: string): string {
  const safeYm = /^\d{4}-\d{2}$/.test(ym) ? ym : '';
  const q = new URLSearchParams();
  if (safeYm) q.set('ym', safeYm);
  if (error) q.set('error', error);
  const qs = q.toString();
  return qs ? `${BASE}?${qs}` : BASE;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: string }).code === 'P2002'
  );
}

function dateOnly(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

const ApproveSchema = z.object({
  employeeId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Minutes outside normal hours (OT). */
  minutes: z.coerce
    .number()
    .int()
    .min(0)
    .max(24 * 60),
  /** Holiday only: minutes inside normal hours, up to 8 h. */
  holidayWorkMinutes: z.coerce
    .number()
    .int()
    .min(0)
    .max(8 * 60, 'ชั่วโมงงานปกติในวันหยุดต้องไม่เกิน 480 นาที')
    .default(0),
  dayType: z.enum(['workday', 'holiday']).default('workday'),
  rateType: z.enum(RATE_TYPES),
  ratePerHour: z.coerce.number().min(0).max(100000).optional(),
  multiplier: z.coerce.number().min(0).max(9.99).optional(),
  note: z.string().trim().max(200).optional(),
  sourceAttendanceId: z.string().uuid().optional(),
});

/** Price an OT entry. PerHourAmount needs no wage; the other two derive the
 *  employee's hourly wage from salary + config. */
async function priceOt(input: {
  employeeId: string;
  /** Every minute claimed, holiday work included. */
  minutes: number;
  isHoliday: boolean;
  holidayWorkMinutes: number;
  rateType: OtRateType;
  ratePerHour?: number;
  multiplier?: number;
}): Promise<Decimal> {
  if (input.rateType === 'PerHourAmount') {
    return computeOtAmount({
      minutes: input.minutes,
      rateType: 'PerHourAmount',
      ratePerHour: input.ratePerHour ?? 0,
      wage: new Decimal(0),
    });
  }
  const [emp, cfg, leaveCfg] = await Promise.all([
    prisma.employee.findUnique({
      where: { id: input.employeeId },
      select: { salaryType: true, baseSalary: true },
    }),
    prisma.payrollConfig.findFirst({
      select: {
        workingDaysPerMonth: true,
        otMultiplier: true,
        otHolidayWorkMultiplier: true,
        otHolidayOtMultiplier: true,
      },
    }),
    getLeaveConfig(),
  ]);
  const wage = emp
    ? hourlyWage({
        salaryType: emp.salaryType,
        baseSalary: emp.baseSalary.toString(),
        standardDayHours:
          input.rateType === 'Legal' ? LEGAL_DAY_HOURS : standardDayMinutes(leaveCfg) / 60,
        workingDaysPerMonth: cfg?.workingDaysPerMonth ?? 30,
      })
    : new Decimal(0);
  if (input.rateType === 'Legal') {
    return computeLegalOtAmount({
      minutes: input.minutes,
      isHoliday: input.isHoliday,
      holidayWorkMinutes: input.holidayWorkMinutes,
      wage,
      rates: {
        workdayOt: cfg?.otMultiplier.toString() ?? '1.5',
        holidayWork: cfg?.otHolidayWorkMultiplier.toString() ?? '1',
        holidayOt: cfg?.otHolidayOtMultiplier.toString() ?? '3',
      },
    });
  }
  return computeOtAmount({
    minutes: input.minutes,
    rateType: 'Multiplier',
    multiplier: input.multiplier ?? 0,
    wage,
  });
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Guarded<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Write an OT change under the payroll month's lock, refusing once the
 * employee's slip for that period is published. OT is paid by the period its
 * date falls in, so a change after publish would reach no payslip at all: an
 * approval would never be paid, and a void would hide money already paid.
 */
async function writeInOpenPeriod<T>(
  employeeId: string,
  date: string,
  write: (tx: Tx) => Promise<T>,
): Promise<Guarded<T>> {
  const { month } = periodContaining(date, await loadCutoffForEmployee(employeeId));
  const result = await withMonthLockRetry<Guarded<T> | 'busy'>(
    () =>
      prisma.$transaction(async (tx) => {
        if (!(await lockPayrollMonth(tx, month))) return 'busy';
        const closed = await tx.payroll.findFirst({
          where: { employeeId, month, status: { not: 'Draft' } },
          select: { id: true },
        });
        if (closed) {
          return {
            ok: false,
            error: `งวดเงินเดือน ${month} ของพนักงานคนนี้เผยแพร่แล้ว — หากต้องการปรับ OT ให้เพิ่มเป็นเงินเพิ่ม/เงินลดในงวดถัดไป`,
          };
        }
        return { ok: true, value: await write(tx) };
      }),
    (r) => r === 'busy',
  );
  return result === 'busy' ? { ok: false, error: 'มีการคำนวณเงินเดือนอยู่ — กรุณาลองใหม่อีกครั้ง' } : result;
}

/** Approve a candidate (or any day) as OT, or add OT manually. */
export async function approveOt(formData: FormData): Promise<void> {
  const { user } = await requirePermission('attendance.overtime.manage');
  const ym = String(formData.get('ym') ?? '');
  const parsed = ApproveSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    redirect(backUrl(ym, parsed.error.issues[0]?.message ?? 'ข้อมูลไม่ถูกต้อง'));
  }
  const d = parsed.data;

  const permitted = await getPermittedBranches(user, 'attendance.overtime.manage');
  const emp = await prisma.employee.findUnique({
    where: { id: d.employeeId },
    select: { branchId: true, assignedBranchIds: true },
  });
  if (!emp || !canActOnEmployeeBranches(permitted, [emp.branchId, ...emp.assignedBranchIds])) {
    redirect(backUrl(ym, 'ไม่พบพนักงาน'));
  }

  const isHoliday = d.dayType === 'holiday';
  const holidayWorkMinutes = isHoliday ? d.holidayWorkMinutes : 0;
  const minutes = d.minutes + holidayWorkMinutes;
  if (minutes < 1 || minutes > 24 * 60) redirect(backUrl(ym, 'กรุณาระบุจำนวนนาที OT'));

  const amount = await priceOt({ ...d, minutes, isHoliday, holidayWorkMinutes });

  let result: Guarded<{ id: string }>;
  try {
    result = await writeInOpenPeriod(d.employeeId, d.date, (tx) =>
      tx.overtimeEntry.create({
        data: {
          employeeId: d.employeeId,
          date: dateOnly(d.date),
          minutes,
          isHoliday,
          holidayWorkMinutes,
          rateType: d.rateType,
          ratePerHour: d.rateType === 'PerHourAmount' ? new Decimal(d.ratePerHour ?? 0) : null,
          multiplier: d.rateType === 'Multiplier' ? new Decimal(d.multiplier ?? 0) : null,
          computedAmount: amount,
          status: 'Approved',
          sourceAttendanceId: d.sourceAttendanceId ?? null,
          note: d.note || null,
          reviewedById: user.id,
          reviewedAt: new Date(),
          createdById: user.id,
        },
        select: { id: true },
      }),
    );
  } catch (err) {
    if (isUniqueViolation(err)) redirect(backUrl(ym, 'วันนี้มีรายการ OT อยู่แล้ว'));
    throw err;
  }
  if (!result.ok) redirect(backUrl(ym, result.error));

  auditLog({
    actorId: user.id,
    action: 'overtime.approve',
    entityType: 'OvertimeEntry',
    entityId: result.value.id,
    after: {
      employeeId: d.employeeId,
      date: d.date,
      minutes,
      isHoliday,
      holidayWorkMinutes,
      rateType: d.rateType,
      amount: amount.toString(),
    },
    metadata: { source: 'admin-ui' },
  });
  redirect(backUrl(ym));
}

/** Dismiss a candidate ("not OT") — a Rejected marker that stops re-surfacing. */
export async function dismissOt(formData: FormData): Promise<void> {
  const { user } = await requirePermission('attendance.overtime.manage');
  const ym = String(formData.get('ym') ?? '');
  const employeeId = String(formData.get('employeeId') ?? '');
  const date = String(formData.get('date') ?? '');
  const sourceAttendanceId = formData.get('sourceAttendanceId');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) redirect(backUrl(ym, 'วันที่ไม่ถูกต้อง'));

  const permitted = await getPermittedBranches(user, 'attendance.overtime.manage');
  const emp = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: { branchId: true, assignedBranchIds: true },
  });
  if (!emp || !canActOnEmployeeBranches(permitted, [emp.branchId, ...emp.assignedBranchIds])) {
    redirect(backUrl(ym, 'ไม่พบพนักงาน'));
  }

  try {
    const row = await prisma.overtimeEntry.create({
      data: {
        employeeId,
        date: dateOnly(date),
        minutes: 0,
        rateType: 'PerHourAmount',
        ratePerHour: new Decimal(0),
        computedAmount: new Decimal(0),
        status: 'Rejected',
        sourceAttendanceId: sourceAttendanceId ? String(sourceAttendanceId) : null,
        reviewedById: user.id,
        reviewedAt: new Date(),
        createdById: user.id,
      },
    });
    auditLog({
      actorId: user.id,
      action: 'overtime.dismiss',
      entityType: 'OvertimeEntry',
      entityId: row.id,
      after: { employeeId, date },
      metadata: { source: 'admin-ui' },
    });
  } catch (err) {
    if (isUniqueViolation(err)) redirect(backUrl(ym, 'วันนี้ตัดสินใจไปแล้ว'));
    throw err;
  }
  redirect(backUrl(ym));
}

/** Void (soft-delete) an OT entry, freeing its (employee, date) slot. */
export async function voidOt(formData: FormData): Promise<void> {
  const { user } = await requirePermission('attendance.overtime.manage');
  const ym = String(formData.get('ym') ?? '');
  const id = String(formData.get('id') ?? '');
  const reason = String(formData.get('reason') ?? '').trim() || null;

  const permitted = await getPermittedBranches(user, 'attendance.overtime.manage');
  const target = await prisma.overtimeEntry.findUnique({
    where: { id },
    select: {
      employeeId: true,
      date: true,
      status: true,
      employee: { select: { branchId: true, assignedBranchIds: true } },
    },
  });
  if (
    !target ||
    !canActOnEmployeeBranches(permitted, [
      target.employee.branchId,
      ...target.employee.assignedBranchIds,
    ])
  ) {
    redirect(backUrl(ym, 'ไม่พบรายการ'));
  }

  const softDelete = (db: Tx | typeof prisma) =>
    db.overtimeEntry.update({
      where: { id },
      data: { deletedAt: new Date(), deletedById: user.id, deleteReason: reason },
      select: { id: true },
    });
  // A "not OT" marker carries no money, so undoing one never needs the lock.
  const result: Guarded<{ id: string }> =
    target.status === 'Approved'
      ? await writeInOpenPeriod(
          target.employeeId,
          target.date.toISOString().slice(0, 10),
          softDelete,
        )
      : { ok: true, value: await softDelete(prisma) };
  if (!result.ok) redirect(backUrl(ym, result.error));
  auditLog({
    actorId: user.id,
    action: 'overtime.void',
    entityType: 'OvertimeEntry',
    entityId: result.value.id,
    metadata: { source: 'admin-ui', reason },
  });
  redirect(backUrl(ym));
}
