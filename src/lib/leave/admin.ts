'use server';

/**
 * Admin-side leave actions: approve + reject.
 *
 * The interesting one is `approveLeaveRequest`. It's the state-transition
 * from "intent" (LeaveRequest row) to "fact" (Attendance(OnLeave) rows
 * for every working day in the range). Both must commit together or
 * neither commits — wrapped in a single Prisma transaction.
 *
 * Working-day expansion:
 *   - Skip the employee's days off (their WorkSchedule; Mon–Sat without one)
 *   - Skip non-archived Holiday rows whose date falls in the range
 *
 * Duplicate / overlap handling:
 *   - The Attendance partial-unique index now EXCLUDES OnLeave, so a date
 *     may hold multiple OnLeave rows (e.g. a morning-half + an afternoon-half
 *     from separate requests). Before inserting, approval runs an explicit
 *     per-date time-overlap guard (segmentsOverlap) and rejects clashing or
 *     full-day-vs-anything requests, so a unique violation can't occur in
 *     normal flow. Each request owns its rows (leaveRequestId) for clean void.
 *
 * Audit:
 *   - `leave.approve` / `leave.reject` actions, with before/after status
 *     + reviewNote + the list of dates that became Attendance rows on
 *     approve (for the inevitable "why was I marked OnLeave on X" support
 *     thread).
 */

import { headers } from 'next/headers';
import { payrollPeriodFor } from '@/lib/advance/period-earnings';
import { isScheduledWorkday, WORK_DAYS_SELECT, workDowsOf } from '@/lib/attendance/schedule';
import { auditLog, auditLogTx } from '@/lib/audit/log';
import { canActOnEmployeeBranches, getPermittedBranches } from '@/lib/auth/branch-scope';
import { requirePermission } from '@/lib/auth/check-permission';
import { prisma } from '@/lib/db/prisma';
import { monthLabelTh } from '@/lib/format';
import { sendNotification } from '@/lib/inngest/events';
import { notifyAdminsInApp } from '@/lib/notifications/in-app-bell';
import { loadCutoffForEmployee } from '@/lib/payroll/cutoff-load';
import { lockEntitlement, remainingMinutes, resolveGrantedMinutes, usedMinutes } from './balance';
import { HOLIDAY_SCOPE_SELECT, holidayDatesForBranch } from './holiday-scope';
import { getLeaveConfig } from './leave-config';
import { asNameByLocale } from './localized-name';
import { deductionForOverQuota, overQuotaMinutesFor, perMinuteRate } from './over-quota';
import { spentMinutes } from './penalty-minutes';
import {
  type DurationParts,
  formatDaysHours,
  type LeaveUnit,
  segmentFor,
  segmentsOverlap,
  splitDaysHours,
  standardDayMinutes,
} from './units';
import { parseInputDate, workingDaysIn } from './working-days';

/** Bell display name — prefer nickname. Mirrors leave/actions.ts. */
function employeeBellName(e: {
  firstName: string;
  lastName: string;
  nickname: string | null;
}): string {
  if (e.nickname && e.nickname.trim().length > 0) return e.nickname;
  return `${e.firstName} ${e.lastName}`.trim();
}

/** Format a Date's Bangkok wall-clock time as "HH:MM" for segment comparison.
 *  OnLeave rows store clockInAt/clockOutAt as the segment bounds on the date. */
function hhmm(d: Date): string {
  return d.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export type ApproveResult =
  | { ok: true; attendanceRowsCreated: number; workingDays: number }
  | {
      ok: false;
      code:
        | 'forbidden'
        | 'not-found'
        | 'not-pending'
        | 'short-note'
        | 'over-quota-block'
        | 'settlement-closed'
        | 'db-error';
      message: string;
    };

export type RejectResult =
  | { ok: true }
  | {
      ok: false;
      code: 'forbidden' | 'not-found' | 'not-pending' | 'short-note' | 'db-error';
      message: string;
    };

const MIN_NOTE_LENGTH = 1; // approval note can be a single "ok"; rejection note we don't enforce more strictly here either

type Input = {
  leaveRequestId: string;
  note: string;
};

export async function approveLeaveRequest(input: Input): Promise<ApproveResult> {
  const { user } = await requirePermission('leave.approve');
  const permitted = await getPermittedBranches(user, 'leave.approve');

  const note = input.note.trim();
  if (note.length < MIN_NOTE_LENGTH) {
    return { ok: false, code: 'short-note', message: 'กรุณาระบุหมายเหตุ' };
  }

  const headerList = await headers();
  const ip =
    headerList.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    headerList.get('x-real-ip') ??
    undefined;
  const userAgent = headerList.get('user-agent') ?? undefined;

  // The notification payload captured INSIDE the tx (so it includes the
  // employee + leave-type data we already have to fetch anyway), then
  // FIRED AFTER the tx commits. Firing inside the tx would leak an event
  // for a tx that later rolls back.
  //
  // We hold the captured data on an object property rather than via
  // `let foo = null`. Reason: TypeScript's flow-analysis loses track of
  // assignments to a let-variable from inside an async closure and
  // narrows the post-tx type to `never`. Object mutation isn't subject
  // to the same narrowing — the property type stays as declared.
  const notifBox: {
    data: {
      recipientUserId: string;
      employeeFirstName: string;
      leaveTypeName: string;
      leaveTypeNameByLocale: Record<string, string> | null;
      startDate: string;
      endDate: string;
      workingDayCount: number;
      duration: DurationParts;
      deductAmount: number | null;
    } | null;
  } = { data: null };

  try {
    const result = await prisma.$transaction<ApproveResult>(async (tx) => {
      const req = await tx.leaveRequest.findUnique({
        where: { id: input.leaveRequestId },
        select: {
          id: true,
          status: true,
          employeeId: true,
          leaveTypeId: true,
          startDate: true,
          endDate: true,
          unit: true,
          startTime: true,
          endTime: true,
          employee: {
            select: {
              firstName: true,
              userId: true,
              salaryType: true,
              baseSalary: true,
              branchId: true,
              assignedBranchIds: true,
              ...WORK_DAYS_SELECT,
            },
          },
          leaveType: {
            select: { name: true, nameByLocale: true, annualQuota: true, overQuotaPolicy: true },
          },
        },
      });

      if (!req) {
        return { ok: false as const, code: 'not-found' as const, message: 'ไม่พบคำขอลา' };
      }
      if (req.status !== 'Pending') {
        return {
          ok: false as const,
          code: 'not-pending' as const,
          message: 'คำขอนี้ถูกตัดสินใจไปแล้ว',
        };
      }

      if (
        !canActOnEmployeeBranches(permitted, [
          req.employee.branchId,
          ...req.employee.assignedBranchIds,
        ])
      ) {
        return { ok: false as const, code: 'not-found' as const, message: 'ไม่พบคำขอลา' };
      }

      // Pull holidays. We extend the lower bound by 1 day so a Sunday
      // holiday immediately before `startDate` correctly contributes a
      // Monday substitute that falls inside the leave range.
      const dayBeforeStart = new Date(req.startDate.getTime() - 86_400_000);
      const holidays = await tx.holiday.findMany({
        where: {
          archivedAt: null,
          date: { gte: dayBeforeStart, lte: req.endDate },
        },
        select: HOLIDAY_SCOPE_SELECT,
      });

      // Company holidays plus the employee's home-branch closures; company
      // holidays get their Monday-after-Sunday substitutes per Thai labor law
      // ("วันหยุดชดเชย"), deduped against admin-entered rows (holiday-scope.ts).
      const expandedHolidays = holidayDatesForBranch(holidays, req.employee.branchId);

      const workingDays = workingDaysIn({
        startDate: req.startDate,
        endDate: req.endDate,
        holidays: expandedHolidays,
        workDows: workDowsOf(req.employee),
      });

      const cfg = await getLeaveConfig();
      const segment = segmentFor(req.unit, cfg, req.startTime, req.endTime);
      if (!segment) {
        return { ok: false as const, code: 'db-error' as const, message: 'ช่วงเวลาการลาไม่ถูกต้อง' };
      }

      // FullDay → one row per working day, each a full standard day.
      // Partial → exactly one row on the single date (workingDays has 1 entry;
      // if 0, the date is a closed day and there is nothing to charge).
      const targetDates = workingDays;
      if (targetDates.length === 0) {
        return {
          ok: false as const,
          code: 'db-error' as const,
          message: 'ไม่มีวันทำงานในช่วงที่เลือก',
        };
      }

      // Per-date time-overlap guard against existing OnLeave rows (a date may
      // hold two disjoint partial leaves, but not overlapping ones / a full day).
      const existing = await tx.attendance.findMany({
        where: {
          employeeId: req.employeeId,
          type: 'OnLeave',
          deletedAt: null,
          date: { in: targetDates },
          leaveRequestId: { not: req.id },
        },
        select: { date: true, clockInAt: true, clockOutAt: true },
      });
      const newStart = req.unit === 'FullDay' ? null : segment.startTime;
      const newEnd = req.unit === 'FullDay' ? null : segment.endTime;
      const clash = existing.find((e) => {
        const eStart = e.clockInAt ? hhmm(e.clockInAt) : null;
        const eEnd = e.clockOutAt ? hhmm(e.clockOutAt) : null;
        return segmentsOverlap(newStart, newEnd, eStart, eEnd);
      });
      if (clash) {
        return {
          ok: false as const,
          code: 'db-error' as const,
          message: `วันที่ ${clash.date.toISOString().slice(0, 10)} มีการลาทับซ้อนอยู่แล้ว`,
        };
      }

      // ── Stranded-settlement guard (leave-approval half of the defect
      //    closed on the void side by voidAttendance, attendance/void.ts)
      //    ────────────────────────────────────────────────────────────────
      //
      // `computeLatePenalty` (payroll/calc.ts) exempts a severe late whose
      // date is in `leaveDates` from its 1-day penalty — that exemption is
      // intentional and stays intentional. The defect is that it can strike
      // RETROACTIVELY: if a SevereLate penalty for this employee was already
      // settled with leave entitlement for a payroll month, and that month
      // has since left Draft (money frozen — isPeriodClosed,
      // penalty-settlement-admin.ts), approving a leave request covering one
      // of that penalty's dates would drop the actual SevereLate day count
      // to zero on the next recompute, and `clearPenaltySettlement` refuses
      // a closed period forever — the leave the employee already paid for
      // the penalty is gone with no way back (no unpublish, no correction
      // document).
      //
      // Scoped to the two penalty kinds `leaveDates` can actually erase:
      // SevereLate and, since 2026-09-01, LateThreeStrike. A late on a leave
      // day is no longer chargeable toward EITHER penalty (see
      // computeLatePenalty), so a settled one of either kind is strandable the
      // same way. `Absent` stays out: `leaveDates` does not exempt an absence,
      // so a settled Absent in the same month is genuinely unaffected by
      // approving THIS leave, and refusing for it would be a false block on
      // ordinary month-end leave processing under time pressure.
      //
      // This scope is load-bearing, not cosmetic: it was SevereLate-only until
      // the three-strike gained its leave exemption, and widening it was part
      // of that change rather than a follow-up. If a future change makes leave
      // affect another penalty kind, this list must grow with it.
      //
      // A request can span multiple dates and therefore multiple payroll
      // months — every target date's month is checked (payrollPeriodFor,
      // SAME cutoff-day arithmetic voidAttendance and the manual attendance
      // form use, SAME DEFAULT_CUTOFF_DAY fallback), not just the start
      // date's.
      //
      // Deliberately NOT wrapped in `lockPayrollMonth` (payroll/month-lock.ts,
      // also used by `setPenaltySettlement`/`publishPayroll`), even though
      // that would close the residual race where a settle and this approval
      // interleave. Tried it; reverted. `lockPayrollMonth` is keyed on the
      // MONTH alone, not on (employee, kind) — `setPenaltySettlement` takes
      // it for every settle, of every kind, for every employee, in that
      // month. Taking it here too would make an ordinary DeductPay leave
      // approval — the common case, unrelated to any SevereLate settlement —
      // contend with, and sometimes lose to (returning a spurious `busy`),
      // a completely unrelated admin settling a completely unrelated
      // employee's Absent penalty in the same calendar month. That is a
      // proven regression, not a hypothetical one: it broke
      // penalty-settlement.integration.test's
      // "never lets a concurrent settle and leave approval jointly overdraw
      // the same (employee, type, year) balance" test, which pins the
      // invariant that a DeductPay approval racing a settle must always
      // succeed (only a Block-policy over-quota refuses it outright). The
      // realistic trigger for THIS guard is an admin approving backdated
      // leave weeks after the month was published — not a live race against
      // an in-flight settle — so the residual window (a settle and this
      // approval's read committing within the same few milliseconds, for
      // the SAME employee's SevereLate, in the SAME month) is narrow, and
      // closing it structurally costs more than it's worth. The
      // entitlement-lock race below (`lockEntitlement`) is unaffected by
      // this decision — it protects a different invariant (the balance
      // itself) and was already closed before this guard existed.
      // The employee's home-branch window (Central Audio cuts at month-end).
      const cutoff = await loadCutoffForEmployee(req.employeeId, tx);
      const monthsCovered = [
        ...new Set(
          targetDates.map((d) =>
            payrollPeriodFor(d.toISOString().slice(0, 10), cutoff).end.slice(0, 7),
          ),
        ),
      ];

      for (const month of monthsCovered) {
        const liveStrandable = await tx.attendancePenaltySettlement.findFirst({
          where: {
            employeeId: req.employeeId,
            month,
            kind: { in: ['SevereLate', 'LateThreeStrike'] },
            deletedAt: null,
          },
          select: { id: true },
        });
        if (!liveStrandable) continue;

        const closed = await tx.payroll.findFirst({
          where: { employeeId: req.employeeId, month, status: { not: 'Draft' } },
          select: { id: true },
        });
        if (closed) {
          return {
            ok: false as const,
            code: 'settlement-closed' as const,
            message: `ไม่สามารถอนุมัติคำขอลานี้ได้ — คำขอนี้ครอบคลุมวันที่อยู่ในรอบเงินเดือน${monthLabelTh(month)} ซึ่งปิดไปแล้ว และมีการหักสิทธิวันลาไปชดเชยค่าปรับมาสายรุนแรงในเดือนนั้นไว้แล้ว หากอนุมัติจะทำให้วันลาที่พนักงานจ่ายไปแล้วถูกริบซ้ำ`,
          };
        }
      }

      // ── Entitlement check (frozen at approval) ─────────────────────────
      const chargedMinutes = segment.minutes * targetDates.length;
      const year = req.startDate.getUTCFullYear();

      // Serialize concurrent approvals for the same employee+type+year so two
      // admins can't both read the same `used` sum and jointly slip under the
      // quota without freezing a deduction (tx runs at ReadCommitted). The
      // advisory xact lock releases automatically at commit/rollback and only
      // ever contends on the same (employee, type, year) triple.
      //
      // `setPenaltySettlement` (payroll/penalty-settlement-admin.ts) takes
      // this SAME lock, via the SAME `lockEntitlement` helper, before it
      // reads this employee's balance to spend leave on a penalty — without
      // that, a settle and an approval here could each read the balance
      // before the other commits and jointly overdraw it. See
      // `lockEntitlement`'s doc-comment (leave/balance.ts) for why a shared
      // function (not two copies of a format string) matters, and
      // penalty-settlement-admin.ts for the deadlock analysis: this function
      // takes ONLY this lock, never the payroll month lock (see the
      // stranded-settlement guard above for why that guard deliberately does
      // NOT take `lockPayrollMonth` either), so it cannot form a cycle with
      // `setPenaltySettlement` or `publishPayroll` (both month, then this;
      // publish only when December pays out unused leave).
      await lockEntitlement(tx, req.employeeId, req.leaveTypeId, year);
      const std = standardDayMinutes(cfg);
      const ent = await tx.leaveEntitlement.findUnique({
        where: {
          employeeId_leaveTypeId_periodYear: {
            employeeId: req.employeeId,
            leaveTypeId: req.leaveTypeId,
            periodYear: year,
          },
        },
        select: { grantedMinutes: true, carryoverMinutes: true, adjustmentMinutes: true },
      });
      const granted = resolveGrantedMinutes(req.leaveType.annualQuota, ent, std);
      const used = await usedMinutes(req.employeeId, req.leaveTypeId, year, tx);
      const penalty = await spentMinutes(req.employeeId, req.leaveTypeId, year, tx);
      const remaining = remainingMinutes(
        {
          grantedMinutes: granted,
          carryoverMinutes: ent?.carryoverMinutes ?? 0,
          adjustmentMinutes: ent?.adjustmentMinutes ?? 0,
        },
        used,
        penalty,
      );
      const overQuota = overQuotaMinutesFor(chargedMinutes, remaining);

      if (overQuota > 0 && req.leaveType.overQuotaPolicy === 'Block') {
        return {
          ok: false as const,
          code: 'over-quota-block' as const,
          message: `เกินสิทธิคงเหลือ (เหลือ ${formatDaysHours(Math.max(0, remaining ?? 0), cfg)}) — ประเภทการลานี้ไม่อนุญาตให้เกินสิทธิ`,
        };
      }

      let deductAmount: number | null = null;
      if (overQuota > 0) {
        const payCfg = await tx.payrollConfig.findFirstOrThrow({
          select: { workingDaysPerMonth: true },
        });
        const rate = perMinuteRate(
          req.employee.salaryType,
          Number(req.employee.baseSalary),
          payCfg.workingDaysPerMonth,
          std,
        );
        deductAmount = deductionForOverQuota(overQuota, rate);
      }

      // Partial leaves carry the segment as clockInAt/clockOutAt so the live
      // board can show the window and OT can reconcile. Build the BANGKOK
      // instant (+07:00, no DST in Thailand) so it renders as the chosen wall-
      // clock time everywhere clockInAt is formatted in Asia/Bangkok — and so
      // the hhmm() round-trip used by the overlap guard is consistent.
      function segInstant(date: Date, time: string): Date {
        return new Date(`${date.toISOString().slice(0, 10)}T${time}:00+07:00`);
      }

      const attendanceRows = targetDates.map((d) => ({
        employeeId: req.employeeId,
        date: d,
        type: 'OnLeave' as const,
        source: 'Manual' as const,
        durationMinutes: segment.minutes,
        clockInAt: segment.startTime ? segInstant(d, segment.startTime) : null,
        clockOutAt: segment.endTime ? segInstant(d, segment.endTime) : null,
        leaveRequestId: req.id,
        createdById: user.id,
      }));

      const inserted = await tx.attendance.createMany({ data: attendanceRows });

      // Mark the LeaveRequest itself approved.
      await tx.leaveRequest.update({
        where: { id: req.id },
        data: {
          status: 'Approved',
          reviewedById: user.id,
          reviewedAt: new Date(),
          reviewNote: note,
          chargedMinutes,
          overQuotaMinutes: overQuota > 0 ? overQuota : null,
          deductAmount,
        },
      });

      await auditLogTx(tx, {
        actorId: user.id,
        action: 'leave.approve',
        entityType: 'LeaveRequest',
        entityId: req.id,
        before: { status: 'Pending' },
        after: {
          status: 'Approved',
          reviewNote: note,
          unit: req.unit,
          chargedMinutes,
          overQuotaMinutes: overQuota,
          deductAmount,
          attendanceRowsCreated: inserted.count,
          workingDays: workingDays.length,
          dates: workingDays.map((d) => d.toISOString().slice(0, 10)),
        },
        metadata: { ip, userAgent, source: 'admin-ui' },
      });

      // Stash for after-tx notification (see comment above the try block).
      notifBox.data = {
        recipientUserId: req.employee.userId,
        employeeFirstName: req.employee.firstName,
        leaveTypeName: req.leaveType.name,
        leaveTypeNameByLocale: asNameByLocale(req.leaveType.nameByLocale),
        startDate: req.startDate.toISOString().slice(0, 10),
        endDate: req.endDate.toISOString().slice(0, 10),
        workingDayCount: workingDays.length,
        duration: splitDaysHours(chargedMinutes, cfg),
        deductAmount,
      };

      return {
        ok: true as const,
        attendanceRowsCreated: inserted.count,
        workingDays: workingDays.length,
      };
    });

    // Fire-and-await notification AFTER the tx commits. Inngest's send is
    // typically <100ms; we don't want the action to block the response on
    // network, but losing the event would be worse than waiting briefly.
    if (result.ok && notifBox.data) {
      await sendNotification(notifBox.data.recipientUserId, {
        kind: 'leave.approved',
        leaveRequestId: input.leaveRequestId,
        employeeFirstName: notifBox.data.employeeFirstName,
        leaveTypeName: notifBox.data.leaveTypeName,
        leaveTypeNameByLocale: notifBox.data.leaveTypeNameByLocale,
        startDate: notifBox.data.startDate,
        endDate: notifBox.data.endDate,
        workingDays: notifBox.data.workingDayCount,
        duration: notifBox.data.duration,
        deductAmount: notifBox.data.deductAmount,
        reviewNote: note,
      });
    }

    // Intentionally NOT revalidatePath('/admin/leave') here: the page is
    // dynamic (it awaits searchParams), so there is no cache to clear — the
    // only effect would be an in-transition RSC refresh that unmounts the
    // review panel's "settled" confirmation before the admin can read it.
    // The panel owns the post-action UX and prompts a manual refresh.
    return result;
  } catch (err) {
    console.error('[approveLeaveRequest] tx failed', err);
    return { ok: false, code: 'db-error', message: 'ระบบขัดข้อง กรุณาลองใหม่อีกครั้ง' };
  }
}

export async function rejectLeaveRequest(input: Input): Promise<RejectResult> {
  const { user } = await requirePermission('leave.approve');
  const permitted = await getPermittedBranches(user, 'leave.approve');

  const note = input.note.trim();
  if (note.length < MIN_NOTE_LENGTH) {
    return { ok: false, code: 'short-note', message: 'กรุณาระบุเหตุผลของการปฏิเสธ' };
  }

  const headerList = await headers();
  const ip =
    headerList.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    headerList.get('x-real-ip') ??
    undefined;
  const userAgent = headerList.get('user-agent') ?? undefined;

  // Object holder to dodge TS's let-in-async-closure → never narrowing.
  // See approveLeaveRequest above for the long-form explanation.
  const rejectNotifBox: {
    data: {
      recipientUserId: string;
      employeeFirstName: string;
      leaveTypeName: string;
      leaveTypeNameByLocale: Record<string, string> | null;
      startDate: string;
      endDate: string;
    } | null;
  } = { data: null };

  try {
    const result = await prisma.$transaction<RejectResult>(async (tx) => {
      const req = await tx.leaveRequest.findUnique({
        where: { id: input.leaveRequestId },
        select: {
          id: true,
          status: true,
          startDate: true,
          endDate: true,
          employee: {
            select: {
              firstName: true,
              userId: true,
              branchId: true,
              assignedBranchIds: true,
            },
          },
          leaveType: { select: { name: true, nameByLocale: true } },
        },
      });
      if (!req) return { ok: false as const, code: 'not-found' as const, message: 'ไม่พบคำขอลา' };
      if (req.status !== 'Pending') {
        return {
          ok: false as const,
          code: 'not-pending' as const,
          message: 'คำขอนี้ถูกตัดสินใจไปแล้ว',
        };
      }

      if (
        !canActOnEmployeeBranches(permitted, [
          req.employee.branchId,
          ...req.employee.assignedBranchIds,
        ])
      ) {
        return { ok: false as const, code: 'not-found' as const, message: 'ไม่พบคำขอลา' };
      }

      await tx.leaveRequest.update({
        where: { id: req.id },
        data: {
          status: 'Rejected',
          reviewedById: user.id,
          reviewedAt: new Date(),
          reviewNote: note,
        },
      });

      await auditLogTx(tx, {
        actorId: user.id,
        action: 'leave.reject',
        entityType: 'LeaveRequest',
        entityId: req.id,
        before: { status: 'Pending' },
        after: { status: 'Rejected', reviewNote: note },
        metadata: { ip, userAgent, source: 'admin-ui' },
      });

      rejectNotifBox.data = {
        recipientUserId: req.employee.userId,
        employeeFirstName: req.employee.firstName,
        leaveTypeName: req.leaveType.name,
        leaveTypeNameByLocale: asNameByLocale(req.leaveType.nameByLocale),
        startDate: req.startDate.toISOString().slice(0, 10),
        endDate: req.endDate.toISOString().slice(0, 10),
      };

      return { ok: true as const };
    });

    if (result.ok && rejectNotifBox.data) {
      await sendNotification(rejectNotifBox.data.recipientUserId, {
        kind: 'leave.rejected',
        leaveRequestId: input.leaveRequestId,
        employeeFirstName: rejectNotifBox.data.employeeFirstName,
        leaveTypeName: rejectNotifBox.data.leaveTypeName,
        leaveTypeNameByLocale: rejectNotifBox.data.leaveTypeNameByLocale,
        startDate: rejectNotifBox.data.startDate,
        endDate: rejectNotifBox.data.endDate,
        workingDays: null,
        reviewNote: note,
      });
    }

    // See approveLeaveRequest: no revalidatePath — page is dynamic and the
    // panel owns the post-action "settled" confirmation + manual refresh.
    return result;
  } catch (err) {
    console.error('[rejectLeaveRequest] tx failed', err);
    return { ok: false, code: 'db-error', message: 'ระบบขัดข้อง กรุณาลองใหม่อีกครั้ง' };
  }
}

// ---------------------------------------------------------------------------
// Admin "record leave on behalf of an employee".
//
// Workers can only self-file leave up to MAX_BACKDATE_DAYS in the past (see
// ./actions.ts). For anything older — the employee was off sick three weeks
// ago and nobody filed it — an admin records it here, with NO lower date
// bound. The created request lands as **Pending**, so it flows through the
// SAME review/approve path as everything else (the admin then approves it in
// the inbox, which expands it into Attendance(OnLeave) rows). That keeps the
// "intent → fact" state machine and the audit trail uniform; this action only
// fills the gap that workers can't reach.
// ---------------------------------------------------------------------------

export type AdminCreateLeaveResult =
  | { ok: true; id: string }
  | {
      ok: false;
      code:
        | 'forbidden'
        | 'employee-not-found'
        | 'employee-archived'
        | 'bad-dates'
        | 'too-far-future'
        | 'bad-leave-type'
        | 'bad-unit'
        | 'bad-segment'
        | 'overlap'
        | 'short-reason'
        | 'db-error';
      message: string;
    };

type AdminCreateLeaveInput = {
  employeeId: string;
  leaveTypeId: string;
  /** YYYY-MM-DD. No lower bound — admins may back-date arbitrarily. */
  startDate: string;
  /** YYYY-MM-DD (inclusive). */
  endDate: string;
  reason: string;
  /** Defaults to FullDay. Partial units must be a single open weekday. */
  unit?: LeaveUnit;
  /** "HH:MM" — required for Hourly; ignored for halves (derived). */
  startTime?: string | null;
  endTime?: string | null;
};

const ADMIN_MAX_FUTURE_DAYS = 365;
const ADMIN_MIN_REASON_LENGTH = 4;

export async function adminCreateLeaveRequest(
  input: AdminCreateLeaveInput,
): Promise<AdminCreateLeaveResult> {
  const { user } = await requirePermission('leave.approve');
  const permitted = await getPermittedBranches(user, 'leave.approve');

  const reason = input.reason.trim();
  if (reason.length < ADMIN_MIN_REASON_LENGTH) {
    return { ok: false, code: 'short-reason', message: 'กรุณากรอกเหตุผลอย่างน้อย 4 ตัวอักษร' };
  }

  const employee = await prisma.employee.findUnique({
    where: { id: input.employeeId },
    select: {
      id: true,
      archivedAt: true,
      status: true,
      firstName: true,
      lastName: true,
      nickname: true,
      branchId: true,
      assignedBranchIds: true,
      ...WORK_DAYS_SELECT,
    },
  });
  if (!employee) {
    return { ok: false, code: 'employee-not-found', message: 'ไม่พบพนักงาน' };
  }
  if (employee.archivedAt || employee.status === 'Archived') {
    return { ok: false, code: 'employee-archived', message: 'พนักงานคนนี้พ้นสภาพแล้ว' };
  }
  if (!canActOnEmployeeBranches(permitted, [employee.branchId, ...employee.assignedBranchIds])) {
    // Out of the actor's branch scope — hide existence behind the not-found code.
    return { ok: false, code: 'employee-not-found', message: 'ไม่พบพนักงาน' };
  }

  const start = parseInputDate(input.startDate);
  const end = parseInputDate(input.endDate);
  if (!start || !end) {
    return { ok: false, code: 'bad-dates', message: 'รูปแบบวันที่ไม่ถูกต้อง' };
  }
  if (end.getTime() < start.getTime()) {
    return { ok: false, code: 'bad-dates', message: 'วันที่สิ้นสุดต้องไม่ก่อนวันเริ่มต้น' };
  }
  // Deliberately NO past-date floor — back-dating is the point. Still cap the
  // future so a typo'd year can't book a request a decade out.
  const todayYmd = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  const today = new Date(`${todayYmd}T00:00:00.000Z`);
  const maxFuture = new Date(today.getTime() + ADMIN_MAX_FUTURE_DAYS * 86_400_000);
  if (end.getTime() > maxFuture.getTime()) {
    return { ok: false, code: 'too-far-future', message: 'วันที่สิ้นสุดไกลเกินไป (มากกว่า 1 ปี)' };
  }

  const lt = await prisma.leaveType.findUnique({
    where: { id: input.leaveTypeId },
    select: {
      id: true,
      name: true,
      archivedAt: true,
      allowFullDay: true,
      allowHalfDay: true,
      allowHourly: true,
    },
  });
  if (!lt || lt.archivedAt) {
    return { ok: false, code: 'bad-leave-type', message: 'ประเภทการลาไม่ถูกต้อง' };
  }

  const unit: LeaveUnit = input.unit ?? 'FullDay';
  const allowed =
    (unit === 'FullDay' && lt.allowFullDay) ||
    ((unit === 'HalfMorning' || unit === 'HalfAfternoon') && lt.allowHalfDay) ||
    (unit === 'Hourly' && lt.allowHourly);
  if (!allowed) {
    return { ok: false, code: 'bad-unit', message: 'ประเภทการลานี้ไม่รองรับหน่วยที่เลือก' };
  }

  const isPartial = unit !== 'FullDay';
  if (isPartial) {
    if (start.getTime() !== end.getTime()) {
      return { ok: false, code: 'bad-segment', message: 'การลาบางส่วนต้องเป็นวันเดียว' };
    }
    if (!isScheduledWorkday(workDowsOf(employee), start.getUTCDay(), false)) {
      return { ok: false, code: 'bad-segment', message: 'ไม่สามารถลาบางส่วนในวันหยุดได้' };
    }
  }

  const cfg = await getLeaveConfig();
  const segment = segmentFor(unit, cfg, input.startTime, input.endTime);
  if (!segment) {
    return { ok: false, code: 'bad-segment', message: 'ช่วงเวลาที่เลือกไม่ถูกต้อง' };
  }

  // Overlap guard mirrors submitLeaveRequest: reject when a day conflicts with
  // an existing Pending/Approved request. Two disjoint partials on a shared
  // date are fine; any full-day overlap (either side) is a conflict.
  const overlaps = await prisma.leaveRequest.findMany({
    where: {
      employeeId: employee.id,
      status: { in: ['Pending', 'Approved'] },
      deletedAt: null,
      startDate: { lte: end },
      endDate: { gte: start },
    },
    select: { unit: true, startTime: true, endTime: true },
  });
  const conflict = overlaps.some((o) => {
    if (unit === 'FullDay' || o.unit === 'FullDay') return true;
    return segmentsOverlap(segment.startTime, segment.endTime, o.startTime, o.endTime);
  });
  if (conflict) {
    return { ok: false, code: 'overlap', message: 'มีคำขอลาที่ทับซ้อนช่วงวัน/เวลานี้อยู่แล้ว' };
  }

  const headerList = await headers();
  const ip =
    headerList.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    headerList.get('x-real-ip') ??
    undefined;
  const userAgent = headerList.get('user-agent') ?? undefined;

  try {
    const created = await prisma.leaveRequest.create({
      data: {
        employeeId: employee.id,
        leaveTypeId: lt.id,
        startDate: start,
        endDate: end,
        reason,
        status: 'Pending',
        unit,
        startTime: segment.startTime,
        endTime: segment.endTime,
      },
      select: { id: true },
    });

    auditLog({
      actorId: user.id,
      action: 'leave.admin-create',
      entityType: 'LeaveRequest',
      entityId: created.id,
      after: {
        employeeId: employee.id,
        leaveTypeId: lt.id,
        startDate: input.startDate,
        endDate: input.endDate,
        unit,
        reason,
      },
      metadata: { ip, userAgent, source: 'admin-ui' },
    });

    // Light up the admin bell so OTHER admins see the new Pending request
    // (the worker LIFF submit does the same). Fire-and-forget.
    void notifyAdminsInApp({
      kind: 'leave.submitted',
      leaveRequestId: created.id,
      employeeName: employeeBellName(employee),
      leaveTypeName: lt.name,
      startDate: input.startDate,
      endDate: input.endDate,
    });

    return { ok: true, id: created.id };
  } catch (err) {
    console.error('[adminCreateLeaveRequest] failed', err);
    return { ok: false, code: 'db-error', message: 'ระบบขัดข้อง กรุณาลองใหม่อีกครั้ง' };
  }
}
