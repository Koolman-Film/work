import Decimal from 'decimal.js';
import { prisma } from '@/lib/db/prisma';
import { outstandingLeaveInWindow } from '@/lib/leave/outstanding-in-window';
import { computeLiveLeaveCharges } from '@/lib/leave/recompute';
import { windowMinutes } from '@/lib/leave/units';
import { calcSso, firstMonthBase } from '@/lib/payroll/calc';
import { loadCutoffForEmployee } from '@/lib/payroll/cutoff-load';
import { firstMonthDaysOff } from '@/lib/payroll/first-month';
import { type AdvanceBalance, calculateAdvanceBalance } from './balance';
import { payrollPeriodFor, periodEarnings } from './period-earnings';

/**
 * The one place that answers "how much can this employee still draw?".
 * Used by the LIFF advance page/form AND the admin approval guard so the
 * two can never disagree.
 *
 * Concurrency backstop: the partial-unique "one Pending advance per employee"
 * index (migration 0021) prevents double-spend races; this read-only helper
 * is not a lock.
 *
 * @param excludeAdvanceId omit one advance from "reserved" — pass the id of
 *   the advance being approved so it doesn't count against itself.
 *
 * Perf: 3-4 queries per call — fine for form/approval; report code should
 * avoid looping this over all employees; advanceReport
 * (src/lib/reports/queries.ts) deliberately accepts the per-employee cost for
 * current-cap columns — bounded by headcount and parallelized.
 */
export async function advanceBalanceFor(
  employeeId: string,
  excludeAdvanceId?: string,
): Promise<AdvanceBalance> {
  const employee = await prisma.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: {
      baseSalary: true,
      salaryType: true,
      workScheduleId: true,
      hasSso: true,
      allowanceAmount: true,
      hiredAt: true,
    },
  });

  // Fetch employee first, then parallelize: reserved advances, the payroll
  // config (SSO rates always; cutoffDay for rate-based earnings), and the
  // active recurring deductions that reduce NET pay.
  const [reservedRows, cfg, recurring, cutoff] = await Promise.all([
    prisma.cashAdvance.findMany({
      where: {
        employeeId,
        deletedAt: null,
        ...(excludeAdvanceId ? { id: { not: excludeAdvanceId } } : {}),
        OR: [{ status: 'Pending' }, { status: 'Approved', isDeducted: false }],
      },
      select: { status: true, amount: true },
    }),
    prisma.payrollConfig.findFirstOrThrow({
      select: {
        ssoRate: true,
        ssoSalaryCap: true,
        ssoAmountCap: true,
        advanceMinRemaining: true,
        workingDaysPerMonth: true,
        firstMonthProrationFrom: true,
      },
    }),
    // "Active" matches the payroll sweep (run.ts): not ended, months left.
    prisma.recurringDeduction.findMany({
      where: { employeeId, endedAt: null, monthsRemaining: { gt: 0 } },
      select: { monthlyAmount: true },
    }),
    // The employee's home-branch cut-off (Central Audio cuts at month-end).
    loadCutoffForEmployee(employeeId),
  ]);

  // NET-pay cap basis: SSO + active recurring + this month's keyed
  // เงินเพิ่ม/เงินลด + this period's over-quota LEAVE. Customer item 7:
  // "เวลาคิดยอดที่เบิกได้ ต้องดู เงินหักประกันสังคม เงินหักยอดยกมา(เงินเพิ่ม/เงินลด) ลา".
  //
  // Leave was excluded until 2026-09-01 because computeLiveLeaveCharges has no
  // lower date bound — it returns every un-swept charge from all time, so
  // folding the raw result in gave anyone carrying a backlog a permanently
  // negative balance (§A0.2, the ฿27,450 case). The sweep stays unbounded on
  // purpose (payroll must still collect old debt); the WINDOW is applied to its
  // result below, so the cap only counts leave that hits THIS period's pay.
  const todayYmd = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  const currentPeriod = payrollPeriodFor(todayYmd, cutoff);
  const currentMonth = currentPeriod.end.slice(0, 7);

  // The salary this month's slip will actually carry: a mid-month hire must not
  // draw against days they are not paid for. Same helpers as payroll/run.ts.
  const fullBase = new Decimal(employee.baseSalary.toString());
  const baseSalary =
    employee.salaryType === 'Monthly'
      ? firstMonthBase(
          fullBase,
          firstMonthDaysOff({
            hiredYmd: employee.hiredAt.toISOString().slice(0, 10),
            month: currentMonth,
            from: cfg.firstMonthProrationFrom?.toISOString().slice(0, 10) ?? null,
          }),
          cfg.workingDaysPerMonth,
        ).incomeBase
      : fullBase;

  const ssoDeduction = employee.hasSso
    ? calcSso(baseSalary, {
        ssoRate: cfg.ssoRate.toString(),
        ssoSalaryCap: cfg.ssoSalaryCap.toString(),
        ssoAmountCap: cfg.ssoAmountCap.toString(),
      }).toNumber()
    : 0;
  const recurringDeduction = recurring.reduce((sum, r) => sum + Number(r.monthlyAmount), 0);

  // Keyed adjustments for the payroll month that CONTAINS today — derived from
  // the cutoff window, NOT todayYmd.slice(0, 7). Near the cutoff those differ,
  // and the calendar month would apply next month's adjustments a few days
  // early. Same window predicate as the payroll sweep in run.ts, so the two
  // agree about which month an adjustment belongs to.
  //
  // Issued sequentially rather than inside the Promise.all above because the
  // month depends on the cut-off rule, which that batch is what fetches. One extra
  // round-trip on a form/approval path is fine; report code must not loop this
  // helper (see the header).
  const [adjustments, overtime] = await Promise.all([
    prisma.payrollAdjustment.findMany({
      where: {
        employeeId,
        deletedAt: null,
        startMonth: { lte: currentMonth },
        OR: [{ endMonth: null }, { endMonth: { gte: currentMonth } }],
      },
      select: { kind: true, amount: true },
    }),
    // Approved OT is on this period's payslip, so it raises the cap like เงินเพิ่ม.
    prisma.overtimeEntry.findMany({
      where: {
        employeeId,
        deletedAt: null,
        status: 'Approved',
        date: {
          gte: new Date(`${currentPeriod.start}T00:00:00.000Z`),
          lte: new Date(`${currentPeriod.end}T00:00:00.000Z`),
        },
      },
      select: { computedAmount: true },
    }),
  ]);
  const otIncome = overtime.reduce((sum, o) => sum + Number(o.computedAmount), 0);
  // Symmetric on purpose: เงินลด lowers the cap, เงินเพิ่ม raises it. The sum can
  // legitimately be NEGATIVE, and calculateAdvanceBalance no longer clamps it.
  const adjustmentNet = adjustments.reduce(
    (sum, a) => sum + (a.kind === 'Deduction' ? Number(a.amount) : -Number(a.amount)),
    0,
  );

  // Over-quota leave landing on THIS period's pay. Scoped to one employee, and
  // the window is applied to the RESULT — never to the query — because
  // computeLiveLeaveCharges replays a whole entitlement year in approval order
  // to decide what exceeded quota. See outstanding-in-window.ts.
  const leaveDeduction = outstandingLeaveInWindow(
    await computeLiveLeaveCharges([employeeId]),
    currentPeriod.start,
    currentPeriod.end,
  );

  const monthlyDeductions =
    ssoDeduction + recurringDeduction + adjustmentNet + leaveDeduction - otIncome;

  let earnings: number | null = null;
  if (employee.salaryType !== 'Monthly') {
    const period = payrollPeriodFor(todayYmd, cutoff);
    const rows = await prisma.attendance.findMany({
      where: {
        employeeId,
        deletedAt: null,
        type: 'CheckIn',
        // Rejected check-ins were ruled invalid by an admin — they must not
        // raise the cap. Disputed (unreviewed) still counts; the admin sees
        // the final number at approval anyway.
        checkInStatus: { not: 'Rejected' },
        date: {
          gte: new Date(`${period.start}T00:00:00.000Z`),
          lte: new Date(`${period.end}T00:00:00.000Z`),
        },
      },
      select: { date: true, clockInAt: true, clockOutAt: true },
    });

    // For Hourly employees, clamp creditable minutes per day to the scheduled
    // shift length to guard against forced-checkout inflation (EOD job closes
    // open check-ins at 22:00). No schedule → no clamp.
    let maxMinutesByDow: Partial<Record<number, number>> | undefined;
    if (employee.salaryType === 'Hourly' && employee.workScheduleId) {
      const scheduleDays = await prisma.workScheduleDay.findMany({
        where: { workScheduleId: employee.workScheduleId },
        select: { dayOfWeek: true, startTime: true, endTime: true },
      });
      maxMinutesByDow = Object.fromEntries(
        scheduleDays.map((d) => [d.dayOfWeek, windowMinutes(d.startTime, d.endTime)]),
      );
    }

    earnings = periodEarnings(
      employee.salaryType,
      Number(employee.baseSalary),
      rows,
      maxMinutesByDow,
    );
  }

  return calculateAdvanceBalance({
    baseSalary: baseSalary.toString(),
    allowanceAmount: employee.allowanceAmount,
    minRemaining: cfg.advanceMinRemaining,
    salaryType: employee.salaryType,
    // Type-cast: Prisma's AdvanceStatus enum includes Rejected/Cancelled
    // too, but our `where` clause filtered those out. The balance helper
    // only handles Pending/Approved.
    reservedAdvances: reservedRows as Array<{
      status: 'Pending' | 'Approved';
      amount: (typeof reservedRows)[number]['amount'];
    }>,
    periodEarnings: earnings,
    monthlyDeductions,
  });
}
