import 'server-only';

/**
 * Aggregation queries behind /admin/reports/* and /liff/summary.
 * Server-only. Dates are UTC-midnight @db.Date semantics; `from`/`to`
 * are inclusive YYYY-MM-DD strings from resolveReportPeriod.
 *
 * Soft-delete: the `prisma` client extension auto-filters deletedAt on
 * find* queries, but NOT on groupBy — so the explicit `deletedAt: null`
 * filters below are load-bearing there, and defence-in-depth elsewhere
 * (matching the convention in app/(liff)/liff/advance/page.tsx).
 *
 * Perf: advanceReport calls advanceBalanceFor per employee (3-6 queries each).
 * Bounded by headcount (tens, not thousands); revisit with a batched query
 * only if a report page measures slow.
 */
import type { Prisma } from '@prisma/client';
import { advanceBalanceFor } from '@/lib/advance/available';
import { employeeBranchScope, type PermittedBranches } from '@/lib/auth/branch-scope';
import { prisma } from '@/lib/db/prisma';
import { remainingByTypeForEmployees } from '@/lib/leave/balance';
import { paidOutMinutesBy, penaltyMinutesBy } from '@/lib/leave/penalty-minutes';
import { computeLiveLeaveCharges } from '@/lib/leave/recompute';

const utc = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);

export type EmployeeFilter = { branchId?: string; departmentId?: string; q?: string };

export function employeeWhere(
  f: EmployeeFilter,
  permitted: PermittedBranches,
): Prisma.EmployeeWhereInput {
  const base: Prisma.EmployeeWhereInput = {
    archivedAt: null,
    ...(f.branchId ? { branchId: f.branchId } : {}),
    ...(f.departmentId ? { departmentId: f.departmentId } : {}),
    ...(f.q
      ? {
          OR: [
            { firstName: { contains: f.q, mode: 'insensitive' as const } },
            { lastName: { contains: f.q, mode: 'insensitive' as const } },
            { nickname: { contains: f.q, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };
  const scope = employeeBranchScope(permitted); // {} for 'all'
  return Object.keys(scope).length ? { AND: [base, scope] } : base;
}

function displayName(e: { firstName: string; lastName: string; nickname: string | null }) {
  return e.nickname?.trim() ? e.nickname : `${e.firstName} ${e.lastName}`.trim();
}

// ── 1) Advances ───────────────────────────────────────────────────────────
export type AdvanceReportRow = {
  employeeId: string;
  name: string;
  approvedInPeriod: number;
  outstandingNow: number; // Approved & !isDeducted, all-time
  availableNow: number | null;
};

export async function advanceReport(
  period: { from: string; to: string },
  filter: EmployeeFilter,
  permitted: PermittedBranches,
): Promise<AdvanceReportRow[]> {
  const employees = await prisma.employee.findMany({
    where: employeeWhere(filter, permitted),
    orderBy: [{ firstName: 'asc' }],
    select: { id: true, firstName: true, lastName: true, nickname: true },
  });
  const ids = employees.map((e) => e.id);
  const [inPeriod, outstanding] = await Promise.all([
    prisma.cashAdvance.groupBy({
      by: ['employeeId'],
      where: {
        employeeId: { in: ids },
        deletedAt: null,
        status: 'Approved',
        // approvedAt is a real timestamp; this UTC-midnight window matches the owner-dashboard
        // convention (bangkokMonthStartUtc → T00:00:00.000Z). Approvals 00:00–07:00 Bangkok on a
        // boundary day bucket into the previous period — known 7h skew, accepted for an advisory report.
        approvedAt: { gte: utc(period.from), lt: new Date(utc(period.to).getTime() + 86_400_000) },
      },
      _sum: { amount: true },
    }),
    prisma.cashAdvance.groupBy({
      by: ['employeeId'],
      where: { employeeId: { in: ids }, deletedAt: null, status: 'Approved', isDeducted: false },
      _sum: { amount: true },
    }),
  ]);
  const inPeriodBy = new Map(inPeriod.map((g) => [g.employeeId, Number(g._sum.amount ?? 0)]));
  const outstandingBy = new Map(outstanding.map((g) => [g.employeeId, Number(g._sum.amount ?? 0)]));

  const balances = await Promise.all(employees.map((e) => advanceBalanceFor(e.id)));
  const rows: AdvanceReportRow[] = employees.map((e, i) => ({
    employeeId: e.id,
    name: displayName(e),
    approvedInPeriod: inPeriodBy.get(e.id) ?? 0,
    outstandingNow: outstandingBy.get(e.id) ?? 0,
    availableNow: balances[i]!.available,
  }));
  return rows;
}

// ── 2) Attendance (late / early-leave minutes) ────────────────────────────
export type AttendanceReportRow = {
  employeeId: string;
  name: string;
  lateCount: number;
  lateMinutes: number;
  earlyCount: number;
  earlyMinutes: number;
  absentDays: number;
  otMinutes: number;
};

export async function attendanceReport(
  period: { from: string; to: string },
  filter: EmployeeFilter,
  permitted: PermittedBranches,
): Promise<AttendanceReportRow[]> {
  const employees = await prisma.employee.findMany({
    where: employeeWhere(filter, permitted),
    orderBy: [{ firstName: 'asc' }],
    select: { id: true, firstName: true, lastName: true, nickname: true },
  });
  const ids = employees.map((e) => e.id);
  const dateRange = { gte: utc(period.from), lte: utc(period.to) };
  const [att, ot] = await Promise.all([
    prisma.attendance.groupBy({
      by: ['employeeId', 'type'],
      where: {
        employeeId: { in: ids },
        deletedAt: null,
        type: { in: ['Late', 'EarlyLeave', 'Absent'] },
        date: dateRange,
      },
      _count: { _all: true },
      _sum: { durationMinutes: true },
    }),
    prisma.overtimeEntry.groupBy({
      by: ['employeeId'],
      where: { employeeId: { in: ids }, deletedAt: null, status: 'Approved', date: dateRange },
      _sum: { minutes: true },
    }),
  ]);
  const otBy = new Map(ot.map((g) => [g.employeeId, g._sum.minutes ?? 0]));
  const attBy = new Map<string, AttendanceReportRow>();
  for (const e of employees) {
    attBy.set(e.id, {
      employeeId: e.id,
      name: displayName(e),
      lateCount: 0,
      lateMinutes: 0,
      earlyCount: 0,
      earlyMinutes: 0,
      absentDays: 0,
      otMinutes: otBy.get(e.id) ?? 0,
    });
  }
  for (const g of att) {
    const row = attBy.get(g.employeeId);
    if (!row) continue;
    if (g.type === 'Late') {
      row.lateCount = g._count._all;
      row.lateMinutes = g._sum.durationMinutes ?? 0;
    } else if (g.type === 'EarlyLeave') {
      row.earlyCount = g._count._all;
      row.earlyMinutes = g._sum.durationMinutes ?? 0;
    } else if (g.type === 'Absent') {
      row.absentDays = g._count._all;
    }
  }
  return [...attBy.values()];
}

// ── 3) Leave by type ─────────────────────────────────────────────────────
export type LeaveReportCell = {
  usedMinutes: number;
  overQuotaMinutes: number;
  deductAmount: number;
};
export type LeaveReportRow = {
  employeeId: string;
  name: string;
  /** leaveTypeId → cell (in-period usage of Approved requests) */
  byType: Record<string, LeaveReportCell>;
  /** leaveTypeId → annual remaining minutes (null = unlimited) */
  remainingByType: Record<string, number | null>;
  /** leaveTypeId → minutes settled against an attendance penalty this year
   *  (see penalty-minutes.ts). Already subtracted out of remainingByType but
   *  NOT part of byType[].usedMinutes — surfaced separately so a caller
   *  showing both used and remaining can display the gap instead of leaving
   *  it unexplained. Presentation only. */
  penaltyByType: Record<string, number>;
  /** Minutes of each type paid out as money at year end. */
  paidOutByType: Record<string, number>;
};

/**
 * @param year Entitlement year for the remaining columns. Custom ranges
 *   spanning two calendar years still get one year's remaining (the year
 *   passed by the caller, typically the range's start year).
 */
export async function leaveReport(
  period: { from: string; to: string },
  filter: EmployeeFilter,
  year: number,
  permitted: PermittedBranches,
): Promise<{ types: Array<{ id: string; name: string }>; rows: LeaveReportRow[] }> {
  const [types, employees] = await Promise.all([
    prisma.leaveType.findMany({
      where: { archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, overQuotaPolicy: true },
    }),
    prisma.employee.findMany({
      where: employeeWhere(filter, permitted),
      orderBy: [{ firstName: 'asc' }],
      select: { id: true, firstName: true, lastName: true, nickname: true },
    }),
  ]);
  const ids = employees.map((e) => e.id);
  const grouped = await prisma.leaveRequest.groupBy({
    by: ['employeeId', 'leaveTypeId'],
    where: {
      employeeId: { in: ids },
      status: 'Approved',
      deletedAt: null,
      // Bucketed by startDate — month-spanning leave counts wholly in its start month,
      // matching usedMinutes' year convention (documented limitation).
      startDate: { gte: utc(period.from), lte: utc(period.to) },
    },
    _sum: { chargedMinutes: true, overQuotaMinutes: true, deductAmount: true },
  });
  const cellBy = new Map<string, LeaveReportCell>();
  for (const g of grouped) {
    cellBy.set(`${g.employeeId}:${g.leaveTypeId}`, {
      usedMinutes: g._sum.chargedMinutes ?? 0,
      overQuotaMinutes: g._sum.overQuotaMinutes ?? 0,
      deductAmount: Number(g._sum.deductAmount ?? 0),
    });
  }

  // For DeductPay types the over-quota minutes + deduction are DERIVED values
  // (they depend on the current entitlement), so we recompute them LIVE here —
  // frozen only for paid leave — so they never drift from the "remaining"
  // column. `usedMinutes` stays the factual stored sum (same as every other
  // leave type); only the two derived columns are overridden.
  const liveDerived = new Map<string, { over: number; deduct: number }>();
  for (const c of await computeLiveLeaveCharges(ids)) {
    if (c.date < period.from || c.date > period.to) continue; // in this period
    const key = `${c.employeeId}:${c.leaveTypeId}`;
    const acc = liveDerived.get(key) ?? { over: 0, deduct: 0 };
    acc.over += c.overQuotaMinutes;
    acc.deduct += c.deductAmount ?? 0;
    liveDerived.set(key, acc);
  }

  const remainingAll = await remainingByTypeForEmployees(ids, year);
  const penaltyAll = await penaltyMinutesBy(ids, year);
  const paidOutAll = await paidOutMinutesBy(ids, year);
  const empty: LeaveReportCell = { usedMinutes: 0, overQuotaMinutes: 0, deductAmount: 0 };
  const rows: LeaveReportRow[] = employees.map((e) => {
    const byType: Record<string, LeaveReportCell> = {};
    const penaltyByType: Record<string, number> = {};
    const paidOutByType: Record<string, number> = {};
    for (const t of types) {
      const key = `${e.id}:${t.id}`;
      const base = cellBy.get(key) ?? empty;
      if (t.overQuotaPolicy === 'DeductPay') {
        const live = liveDerived.get(key);
        byType[t.id] = {
          usedMinutes: base.usedMinutes,
          overQuotaMinutes: live?.over ?? 0,
          deductAmount: live?.deduct ?? 0,
        };
      } else {
        byType[t.id] = base;
      }
      penaltyByType[t.id] = penaltyAll.get(key) ?? 0;
      paidOutByType[t.id] = paidOutAll.get(key) ?? 0;
    }
    return {
      employeeId: e.id,
      name: displayName(e),
      byType,
      remainingByType: remainingAll[e.id] ?? {},
      penaltyByType,
      paidOutByType,
    };
  });
  return { rows, types: types.map((t) => ({ id: t.id, name: t.name })) };
}

// ── Drill-down detail (which date ranges, per employee) ───────────────────
// Backs the expandable report rows: the summary tables show per-employee
// totals; these return the individual leave/advance line items for the same
// period + filter, keyed by employeeId.

export type LeaveDetailItem = {
  id: string;
  leaveTypeName: string;
  /** @db.Date UTC-midnight; format at the view layer. */
  startDate: Date;
  endDate: Date;
  unit: string;
  chargedMinutes: number;
  overQuotaMinutes: number;
};

export async function leaveDetail(
  period: { from: string; to: string },
  filter: EmployeeFilter,
  permitted: PermittedBranches,
): Promise<Record<string, LeaveDetailItem[]>> {
  const employees = await prisma.employee.findMany({
    where: employeeWhere(filter, permitted),
    select: { id: true },
  });
  const ids = employees.map((e) => e.id);
  const reqs = await prisma.leaveRequest.findMany({
    where: {
      employeeId: { in: ids },
      status: 'Approved',
      deletedAt: null,
      // Bucketed by startDate — same convention as leaveReport's totals.
      startDate: { gte: utc(period.from), lte: utc(period.to) },
    },
    select: {
      id: true,
      employeeId: true,
      startDate: true,
      endDate: true,
      unit: true,
      chargedMinutes: true,
      overQuotaMinutes: true,
      leaveType: { select: { name: true } },
    },
    orderBy: { startDate: 'asc' },
  });
  const out: Record<string, LeaveDetailItem[]> = {};
  for (const r of reqs) {
    let list = out[r.employeeId];
    if (!list) {
      list = [];
      out[r.employeeId] = list;
    }
    list.push({
      id: r.id,
      leaveTypeName: r.leaveType.name,
      startDate: r.startDate,
      endDate: r.endDate,
      unit: r.unit,
      chargedMinutes: r.chargedMinutes ?? 0,
      overQuotaMinutes: r.overQuotaMinutes ?? 0,
    });
  }
  return out;
}

export type AdvanceDetailItem = {
  id: string;
  amount: number;
  /** When the advance was approved (the in-period anchor). */
  approvedAt: Date | null;
  isDeducted: boolean;
};

export async function advanceDetail(
  period: { from: string; to: string },
  filter: EmployeeFilter,
  permitted: PermittedBranches,
): Promise<Record<string, AdvanceDetailItem[]>> {
  const employees = await prisma.employee.findMany({
    where: employeeWhere(filter, permitted),
    select: { id: true },
  });
  const ids = employees.map((e) => e.id);
  const advances = await prisma.cashAdvance.findMany({
    where: {
      employeeId: { in: ids },
      deletedAt: null,
      status: 'Approved',
      // Same UTC-midnight window as advanceReport.approvedInPeriod.
      approvedAt: { gte: utc(period.from), lt: new Date(utc(period.to).getTime() + 86_400_000) },
    },
    select: { id: true, employeeId: true, amount: true, approvedAt: true, isDeducted: true },
    orderBy: { approvedAt: 'asc' },
  });
  const out: Record<string, AdvanceDetailItem[]> = {};
  for (const a of advances) {
    let list = out[a.employeeId];
    if (!list) {
      list = [];
      out[a.employeeId] = list;
    }
    list.push({
      id: a.id,
      amount: Number(a.amount),
      approvedAt: a.approvedAt,
      isDeducted: a.isDeducted,
    });
  }
  return out;
}

// ── Per-day facts and people, for the report screens ──────────────────────
// The totals above stay the single source for every number that must tie out
// with payroll and the downloaded files. These add what the screens need on
// top: who each person is, and on which days things happened.

export type ReportPerson = {
  id: string;
  /** Same display name as the report rows and files. */
  name: string;
  firstName: string;
  lastName: string;
  nickname: string | null;
  photoKey: string | null;
  branchId: string;
  branch: string;
  department: string | null;
};

export async function reportPeople(
  filter: EmployeeFilter,
  permitted: PermittedBranches,
): Promise<ReportPerson[]> {
  const employees = await prisma.employee.findMany({
    where: employeeWhere(filter, permitted),
    orderBy: [{ firstName: 'asc' }],
    select: {
      id: true,
      firstName: true,
      lastName: true,
      nickname: true,
      photoKey: true,
      branchId: true,
      branch: { select: { name: true } },
      department: { select: { name: true } },
    },
  });
  return employees.map((e) => ({
    id: e.id,
    name: displayName(e),
    firstName: e.firstName,
    lastName: e.lastName,
    nickname: e.nickname,
    photoKey: e.photoKey,
    branchId: e.branchId,
    branch: e.branch.name,
    department: e.department?.name ?? null,
  }));
}

export type AttendanceDayItem = {
  id: string;
  employeeId: string;
  /** YYYY-MM-DD */
  date: string;
  kind: 'Late' | 'EarlyLeave' | 'Absent' | 'OT';
  minutes: number;
};

/** The individual entries that `attendanceReport` adds up, oldest first. */
export async function attendanceDays(
  period: { from: string; to: string },
  filter: EmployeeFilter,
  permitted: PermittedBranches,
): Promise<AttendanceDayItem[]> {
  const employee = employeeWhere(filter, permitted);
  const date = { gte: utc(period.from), lte: utc(period.to) };
  const [att, ot] = await Promise.all([
    prisma.attendance.findMany({
      where: { employee, deletedAt: null, type: { in: ['Late', 'EarlyLeave', 'Absent'] }, date },
      select: { id: true, employeeId: true, date: true, type: true, durationMinutes: true },
    }),
    prisma.overtimeEntry.findMany({
      where: { employee, deletedAt: null, status: 'Approved', date },
      select: { id: true, employeeId: true, date: true, minutes: true },
    }),
  ]);
  const items: AttendanceDayItem[] = [
    ...att.map((a) => ({
      id: a.id,
      employeeId: a.employeeId,
      date: a.date.toISOString().slice(0, 10),
      kind: a.type as 'Late' | 'EarlyLeave' | 'Absent',
      minutes: a.durationMinutes ?? 0,
    })),
    ...ot.map((o) => ({
      id: o.id,
      employeeId: o.employeeId,
      date: o.date.toISOString().slice(0, 10),
      kind: 'OT' as const,
      minutes: o.minutes,
    })),
  ];
  return items.sort((a, b) => a.date.localeCompare(b.date));
}

export type LeaveDayItem = {
  employeeId: string;
  /** YYYY-MM-DD */
  date: string;
  requestId: string | null;
  leaveTypeName: string;
  unit: string;
  startTime: string | null;
  endTime: string | null;
  /** The whole request's range — may begin before the period. */
  startDate: string;
  endDate: string;
};

/**
 * Who is actually away on each day of the period (approved leave only; weekly
 * days off and holidays have no row). Unlike `leaveReport`, which counts a
 * request wholly in the month it starts, this includes leave that began earlier
 * and is still running — a long maternity leave, for example.
 */
export async function leaveDays(
  period: { from: string; to: string },
  filter: EmployeeFilter,
  permitted: PermittedBranches,
): Promise<LeaveDayItem[]> {
  const rows = await prisma.attendance.findMany({
    where: {
      employee: employeeWhere(filter, permitted),
      deletedAt: null,
      type: 'OnLeave',
      date: { gte: utc(period.from), lte: utc(period.to) },
    },
    orderBy: { date: 'asc' },
    select: {
      employeeId: true,
      date: true,
      leaveRequest: {
        select: {
          id: true,
          startDate: true,
          endDate: true,
          unit: true,
          startTime: true,
          endTime: true,
          leaveType: { select: { name: true } },
        },
      },
    },
  });
  return rows.map((r) => {
    const date = r.date.toISOString().slice(0, 10);
    const req = r.leaveRequest;
    return {
      employeeId: r.employeeId,
      date,
      requestId: req?.id ?? null,
      leaveTypeName: req?.leaveType.name ?? 'ลา',
      unit: req?.unit ?? 'FullDay',
      startTime: req?.startTime ?? null,
      endTime: req?.endTime ?? null,
      startDate: req?.startDate.toISOString().slice(0, 10) ?? date,
      endDate: req?.endDate.toISOString().slice(0, 10) ?? date,
    };
  });
}
