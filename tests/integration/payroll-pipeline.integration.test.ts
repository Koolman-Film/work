import { Prisma } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db/prisma';
import { WITHOUT_LEAVER_DRAFTS } from '@/lib/payroll/leaver-drafts';
import {
  lockPayroll,
  payrollRowDetail,
  payrollRowDetailRaw,
  previewPayrollDrafts,
  publishPayroll,
  runPayrollDraft,
} from '@/lib/payroll/run';

/**
 * Integration tests for the payroll run/publish pipeline against the dedicated
 * `koolman_test` database. Covers the parts the pure calc.test.ts can't: input
 * GATHERING, Draft persistence, and the publish-time SWEEPS (advance/leave
 * stamping, recurring-deduction decrement) — plus the freeze/idempotency rules.
 */

const MONTH = '2026-06';
const inMonth = new Date('2026-06-15T00:00:00.000Z');

function uid(): string {
  return crypto.randomUUID();
}

/** Wipe transactional tables (dedicated DB) and re-seed the required singletons. */
async function reset() {
  await prisma.payroll.deleteMany({});
  await prisma.overtimeEntry.deleteMany({});
  await prisma.attendance.deleteMany({});
  await prisma.cashAdvance.deleteMany({});
  await prisma.recurringDeduction.deleteMany({});
  await prisma.payrollAdjustment.deleteMany({});
  await prisma.leaveRequest.deleteMany({});
  await prisma.leaveEntitlement.deleteMany({});
  await prisma.employee.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.leaveType.deleteMany({});
  await prisma.branch.deleteMany({});
  await prisma.payrollConfig.deleteMany({});
  await prisma.leaveConfig.deleteMany({});

  await prisma.payrollConfig.create({
    data: {
      ssoRate: new Prisma.Decimal('0.05'),
      ssoSalaryCap: new Prisma.Decimal(15_000),
      ssoAmountCap: new Prisma.Decimal(750),
      otMultiplier: new Prisma.Decimal('1.5'),
      absentDeductionPerDay: new Prisma.Decimal(500),
      lateDeduction: new Prisma.Decimal(100),
      earlyLeaveDeduction: new Prisma.Decimal(100),
    },
  });
  await prisma.leaveConfig.create({ data: {} });
}

async function makeEmployee(opts: {
  baseSalary: number;
  hasSso?: boolean;
  allowanceLabel?: string;
  allowanceAmount?: number;
}) {
  const user = await prisma.user.create({ data: {} });
  const branch = await prisma.branch.create({ data: { name: `Branch-${uid().slice(0, 8)}` } });
  return prisma.employee.create({
    data: {
      userId: user.id,
      firstName: 'Test',
      lastName: 'Worker',
      branchId: branch.id,
      salaryType: 'Monthly',
      baseSalary: new Prisma.Decimal(opts.baseSalary),
      hasSso: opts.hasSso ?? false,
      allowanceLabel: opts.allowanceLabel ?? null,
      allowanceAmount: new Prisma.Decimal(opts.allowanceAmount ?? 0),
      status: 'Active',
      hiredAt: new Date('2026-01-01'),
    },
  });
}

beforeEach(reset);
afterAll(async () => {
  await prisma.$disconnect();
});

describe('runPayrollDraft', () => {
  it('gathers inputs and computes the deduction buckets', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000 });
    await prisma.cashAdvance.create({
      data: {
        employeeId: emp.id,
        amount: new Prisma.Decimal(3_000),
        status: 'Approved',
        requestedAt: inMonth,
      },
    });
    await prisma.attendance.create({
      data: {
        employeeId: emp.id,
        date: inMonth,
        type: 'Absent',
        source: 'Manual',
        createdById: uid(),
      },
    });

    const res = await runPayrollDraft(MONTH);
    expect(res.calculated).toBe(1);

    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(row.status).toBe('Draft');
    expect(Number(row.incomeBase)).toBe(20_000);
    expect(Number(row.deductAdvance)).toBe(3_000);
    // Day rate = 20000/30 = 666.666..., rounded to 2dp = 666.67 (own day
    // rate, not the old flat ฿500).
    expect(Number(row.deductAttendance)).toBe(666.67); // 1 absent × ฿666.67
    expect(Number(row.deductSso)).toBe(0); // hasSso false
    expect(Number(row.netPay)).toBe(16_333.33); // 20000 − 3000 − 666.67
  });

  it('windows attendance by the payroll cutoff, not the calendar month (C8)', async () => {
    // cutoff 26 → the 2026-06 period is 2026-05-27 .. 2026-06-26 (inclusive).
    await prisma.payrollConfig.updateMany({ data: { cutoffDay: 26 } });
    const emp = await makeEmployee({ baseSalary: 20_000 });
    const absent = (ymd: string) =>
      prisma.attendance.create({
        data: {
          employeeId: emp.id,
          date: new Date(`${ymd}T00:00:00.000Z`),
          type: 'Absent',
          source: 'Manual',
          createdById: uid(),
        },
      });
    await absent('2026-05-27'); // first day of window → counts
    await absent('2026-06-26'); // cutoff day, inclusive → counts
    await absent('2026-05-26'); // day before window → excluded (prev period)
    await absent('2026-06-27'); // day after cutoff → excluded (next period)

    await runPayrollDraft(MONTH);
    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    // 2 in-window absents × day rate (20000/30 = 666.666...67) = 1333.33
    expect(Number(row.deductAttendance)).toBe(1_333.33); // only the 2 in-window absents
  });

  it('windows advances by the payroll cutoff — a เบิก after the cutoff rolls to next month (C8)', async () => {
    // cutoff 26 → the 2026-06 period is 2026-05-27 .. 2026-06-26 (inclusive).
    // A เบิก REQUESTED after the 26th belongs to the NEXT month's payslip, not June.
    await prisma.payrollConfig.updateMany({ data: { cutoffDay: 26 } });
    const emp = await makeEmployee({ baseSalary: 20_000 });
    const advance = (ymd: string, amount: number) =>
      prisma.cashAdvance.create({
        data: {
          employeeId: emp.id,
          amount: new Prisma.Decimal(amount),
          status: 'Approved',
          requestedAt: new Date(`${ymd}T00:00:00.000Z`),
        },
      });
    await advance('2026-06-20', 1_000); // within window → counts in June
    await advance('2026-06-26', 2_000); // cutoff day, inclusive → counts in June
    await advance('2026-06-28', 4_000); // after cutoff → excluded (rolls to July)

    await runPayrollDraft(MONTH);
    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(Number(row.deductAdvance)).toBe(3_000); // only the two in-window เบิก (1000 + 2000)
  });

  // ── Late penalties (C9) — defaults from reset()'s config: 3-strike on,
  // severe on (>30 min). Window for 2026-06 @ cutoff 25 = 2026-05-26..06-25.
  const lateRow = (employeeId: string, ymd: string, minutes: number) =>
    prisma.attendance.create({
      data: {
        employeeId,
        date: new Date(`${ymd}T00:00:00.000Z`),
        type: 'Late',
        source: 'Manual',
        durationMinutes: minutes,
        createdById: uid(),
      },
    });

  it('charges one absent-day per N ordinary lates (C9 three-strike replaces flat)', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000 });
    await lateRow(emp.id, '2026-06-10', 10);
    await lateRow(emp.id, '2026-06-11', 12);
    await lateRow(emp.id, '2026-06-12', 8); // 3 ordinary lates → 1 day
    await runPayrollDraft(MONTH);
    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    // 1 day @ this employee's own day rate = 20000/30 = 666.67, not 3 × ฿100 flat
    expect(Number(row.deductAttendance)).toBe(666.67);
  });

  it('charges one absent-day for a severe late with no leave that day (C9)', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000 });
    await lateRow(emp.id, '2026-06-15', 45); // > 30 min → severe
    await runPayrollDraft(MONTH);
    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    // 20000/30 = 666.67 (this employee's own day rate)
    expect(Number(row.deductAttendance)).toBe(666.67);
  });

  it('exempts a severe late when the employee had approved leave that day (C9)', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000 });
    const lt = await prisma.leaveType.create({
      data: { name: `ลากิจ-${uid().slice(0, 8)}`, annualQuota: 10 },
    });
    await lateRow(emp.id, '2026-06-15', 45); // severe…
    await prisma.leaveRequest.create({
      data: {
        employeeId: emp.id,
        leaveTypeId: lt.id,
        startDate: new Date('2026-06-15T00:00:00.000Z'),
        endDate: new Date('2026-06-15T00:00:00.000Z'),
        reason: 'personal',
        status: 'Approved',
      },
    });
    await runPayrollDraft(MONTH);
    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(Number(row.deductAttendance)).toBe(0); // …but exempt — leave covers the day
  });
});

describe('publishPayroll', () => {
  it('stamps swept advances/leave and decrements recurring deductions', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000, hasSso: true });
    const advance = await prisma.cashAdvance.create({
      data: {
        employeeId: emp.id,
        amount: new Prisma.Decimal(3_000),
        status: 'Approved',
        requestedAt: inMonth,
      },
    });
    const recurring = await prisma.recurringDeduction.create({
      data: {
        employeeId: emp.id,
        reason: 'loan',
        monthlyAmount: new Prisma.Decimal(1_000),
        monthsRemaining: 2,
      },
    });
    // Leave deduction is DERIVED, not a stored flat amount: a DeductPay leave
    // with a zero entitlement → the whole charged day is over quota. rate =
    // 20000/30/420 = 1.5873/min, so 420 over-quota min = ฿666.67 (one day's pay).
    const leaveType = await prisma.leaveType.create({
      data: { name: `LT-${uid().slice(0, 8)}`, overQuotaPolicy: 'DeductPay', annualQuota: 3 },
    });
    await prisma.leaveEntitlement.create({
      data: {
        employeeId: emp.id,
        leaveTypeId: leaveType.id,
        periodYear: 2026,
        grantedMinutes: 0,
        carryoverMinutes: 0,
        adjustmentMinutes: 0,
      },
    });
    const leave = await prisma.leaveRequest.create({
      data: {
        employeeId: emp.id,
        leaveTypeId: leaveType.id,
        startDate: inMonth,
        endDate: inMonth,
        reason: 'over quota',
        status: 'Approved',
        // The frozen snapshot is deliberately STALE (over 0 / no deduct) to prove
        // the draft derives the deduction live and publish freezes the live value.
        chargedMinutes: 420,
        overQuotaMinutes: 0,
        deductAmount: null,
      },
    });

    await runPayrollDraft(MONTH);
    const res = await publishPayroll(MONTH);
    expect(res.published).toHaveLength(1);

    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(row.status).toBe('Published');
    expect(row.publishedAt).not.toBeNull();
    expect(Number(row.deductSso)).toBe(750); // 5% of capped 15,000
    expect(Number(row.deductAdvance)).toBe(3_000);
    expect(Number(row.deductDebt)).toBe(1_000);
    expect(Number(row.deductLeave)).toBe(666.67); // derived live, not the stale snapshot
    expect(Number(row.netPay)).toBe(14_583.33); // 20000 − 750 − 3000 − 1000 − 666.67

    // Sweeps stamped.
    const adv = await prisma.cashAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    expect(adv.isDeducted).toBe(true);
    expect(adv.deductedInPayrollId).toBe(row.id);

    const rec = await prisma.recurringDeduction.findUniqueOrThrow({ where: { id: recurring.id } });
    expect(rec.monthsRemaining).toBe(1);
    expect(rec.endedAt).toBeNull();

    // Leave stamped AND the live value FROZEN onto the row (it must never move
    // again once paid, even if the entitlement is later edited).
    const lv = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: leave.id } });
    expect(lv.deductedInPayrollId).toBe(row.id);
    expect(lv.overQuotaMinutes).toBe(420);
    expect(Number(lv.deductAmount)).toBe(666.67);
  });

  it('derives leave deduction live from the entitlement, then freezes it at publish', async () => {
    // The whole point of derive-on-read: editing an entitlement must change the
    // NEXT draft with zero manual recompute, and publishing must freeze the
    // value so a later entitlement edit can never move a paid payroll.
    const emp = await makeEmployee({ baseSalary: 20_000 });
    const leaveType = await prisma.leaveType.create({
      data: { name: `LT-${uid().slice(0, 8)}`, overQuotaPolicy: 'DeductPay', annualQuota: 3 },
    });
    // Start fully within quota (1 granted day vs a 1-day leave) → no deduction.
    const ent = await prisma.leaveEntitlement.create({
      data: {
        employeeId: emp.id,
        leaveTypeId: leaveType.id,
        periodYear: 2026,
        grantedMinutes: 420,
        carryoverMinutes: 0,
        adjustmentMinutes: 0,
      },
    });
    await prisma.leaveRequest.create({
      data: {
        employeeId: emp.id,
        leaveTypeId: leaveType.id,
        startDate: inMonth,
        endDate: inMonth,
        reason: 'leave',
        status: 'Approved',
        chargedMinutes: 420,
      },
    });

    await runPayrollDraft(MONTH);
    let row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(Number(row.deductLeave)).toBe(0); // within quota

    // Shrink the entitlement to zero — NO recompute tool is run.
    await prisma.leaveEntitlement.update({ where: { id: ent.id }, data: { grantedMinutes: 0 } });

    await runPayrollDraft(MONTH); // draft re-derives live
    row = await prisma.payroll.findFirstOrThrow({ where: { employeeId: emp.id, month: MONTH } });
    expect(Number(row.deductLeave)).toBe(666.67); // now fully over quota — no manual step

    await publishPayroll(MONTH); // freezes the live value onto the leave + payroll

    // Grow the entitlement back AFTER publish — the paid payroll must not move.
    await prisma.leaveEntitlement.update({ where: { id: ent.id }, data: { grantedMinutes: 420 } });
    const res = await runPayrollDraft(MONTH);
    expect(res.frozen).toBe(1);
    expect(res.calculated).toBe(0);
    row = await prisma.payroll.findFirstOrThrow({ where: { employeeId: emp.id, month: MONTH } });
    expect(Number(row.deductLeave)).toBe(666.67); // frozen, even though quota now covers it
  });

  it('sums per-leave satang-rounded deductions (not the aggregate) into deductLeave', async () => {
    // rate = 4200/30/420 = ฿0.3333…/min. Each 10-min over-quota leave rounds to
    // ฿3.33 individually → Σ ฿6.66. Rounding the 20-min aggregate would give
    // ฿6.67 — the publish must freeze ฿3.33 per leave and the slip must show 6.66.
    const emp = await makeEmployee({ baseSalary: 4_200 });
    const leaveType = await prisma.leaveType.create({
      data: { name: `LT-${uid().slice(0, 8)}`, overQuotaPolicy: 'DeductPay', annualQuota: 1 },
    });
    await prisma.leaveEntitlement.create({
      data: {
        employeeId: emp.id,
        leaveTypeId: leaveType.id,
        periodYear: 2026,
        grantedMinutes: 0, // every charged minute is over quota
        carryoverMinutes: 0,
        adjustmentMinutes: 0,
      },
    });
    const mkLeave = (dayOfMonth: string, reviewedHour: string) =>
      prisma.leaveRequest.create({
        data: {
          employeeId: emp.id,
          leaveTypeId: leaveType.id,
          startDate: new Date(`2026-06-${dayOfMonth}T00:00:00.000Z`),
          endDate: new Date(`2026-06-${dayOfMonth}T00:00:00.000Z`),
          reason: 'over',
          status: 'Approved',
          chargedMinutes: 10,
          reviewedAt: new Date(`2026-06-${dayOfMonth}T${reviewedHour}:00:00Z`),
        },
      });
    const l1 = await mkLeave('10', '01');
    const l2 = await mkLeave('11', '01');

    await runPayrollDraft(MONTH);
    let row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(Number(row.deductLeave)).toBe(6.66); // 3.33 + 3.33, NOT 6.67
    expect(Number(row.netPay)).toBe(4_193.34); // 4200 − 6.66

    await publishPayroll(MONTH);
    // Each leave frozen to its OWN rounded value.
    for (const id of [l1.id, l2.id]) {
      const lv = await prisma.leaveRequest.findUniqueOrThrow({ where: { id } });
      expect(Number(lv.deductAmount)).toBe(3.33);
      expect(lv.overQuotaMinutes).toBe(10);
    }
    row = await prisma.payroll.findFirstOrThrow({ where: { employeeId: emp.id, month: MONTH } });
    expect(Number(row.deductLeave)).toBe(6.66);
  });

  it('is idempotent — re-publishing does not double-sweep', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000 });
    const recurring = await prisma.recurringDeduction.create({
      data: {
        employeeId: emp.id,
        reason: 'loan',
        monthlyAmount: new Prisma.Decimal(1_000),
        monthsRemaining: 2,
      },
    });

    await runPayrollDraft(MONTH);
    await publishPayroll(MONTH);
    const after1 = await prisma.recurringDeduction.findUniqueOrThrow({
      where: { id: recurring.id },
    });
    expect(after1.monthsRemaining).toBe(1);

    // Second publish: the row is already Published → skipped, no second decrement.
    const res2 = await publishPayroll(MONTH);
    expect(res2.published).toHaveLength(0);
    const after2 = await prisma.recurringDeduction.findUniqueOrThrow({
      where: { id: recurring.id },
    });
    expect(after2.monthsRemaining).toBe(1);
    expect(await prisma.payroll.count({ where: { employeeId: emp.id, month: MONTH } })).toBe(1);
  });

  it('leaves Published rows frozen on a later draft recalculation', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000 });
    await runPayrollDraft(MONTH);
    await publishPayroll(MONTH);

    const res = await runPayrollDraft(MONTH);
    expect(res.frozen).toBe(1);
    expect(res.calculated).toBe(0);
    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(row.status).toBe('Published'); // not reverted to Draft
  });
});

describe('lockPayroll', () => {
  it('flips Published rows to Locked', async () => {
    await makeEmployee({ baseSalary: 20_000 });
    await runPayrollDraft(MONTH);
    await publishPayroll(MONTH);

    // Returns the locked rows' ids, not a count — the caller audits them, and
    // AuditLog.entityId is @db.Uuid.
    const locked = await lockPayroll(MONTH);
    expect(locked).toHaveLength(1);
    expect(locked[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    const rows = await prisma.payroll.findMany({ where: { month: MONTH } });
    expect(rows.every((r) => r.status === 'Locked')).toBe(true);
  });
});

describe('previewPayrollDrafts (stale-draft detection)', () => {
  it('recomputes a fresh draft that differs once inputs change after คำนวณ', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000 });
    await runPayrollDraft(MONTH); // draft with no deductions

    const stored = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(Number(stored.deductAdvance)).toBe(0);

    // An advance is approved AFTER the draft was calculated.
    await prisma.cashAdvance.create({
      data: {
        employeeId: emp.id,
        amount: new Prisma.Decimal(2_000),
        status: 'Approved',
        requestedAt: inMonth,
      },
    });

    const fresh = await previewPayrollDrafts(MONTH);
    const f = fresh.get(emp.id);
    expect(f).toBeDefined();
    // Fresh recompute reflects the new advance → differs from the stored draft (stale).
    expect(Number(f?.deductAdvance)).toBe(2_000);
    expect(Number(f?.deductAdvance)).not.toBe(Number(stored.deductAdvance));
  });
});

describe('publishPayroll per-employee', () => {
  beforeEach(reset);

  it('publishes one employee, leaves the other as Draft', async () => {
    const a = await makeEmployee({ baseSalary: 20000, hasSso: true });
    const b = await makeEmployee({ baseSalary: 18000, hasSso: true });
    await runPayrollDraft(MONTH);

    const res = await publishPayroll(MONTH, { employeeId: a.id });
    expect(res.published.map((p) => p.employeeId)).toEqual([a.id]);

    const rowA = await prisma.payroll.findUnique({
      where: { employeeId_month: { employeeId: a.id, month: MONTH } },
    });
    const rowB = await prisma.payroll.findUnique({
      where: { employeeId_month: { employeeId: b.id, month: MONTH } },
    });
    expect(rowA?.status).toBe('Published');
    expect(rowB?.status).toBe('Draft');
  });

  it('only sweeps the targeted employee advances; re-publish is a no-op', async () => {
    const a = await makeEmployee({ baseSalary: 20000, hasSso: false });
    const b = await makeEmployee({ baseSalary: 20000, hasSso: false });
    const advA = await prisma.cashAdvance.create({
      data: {
        employeeId: a.id,
        amount: new Prisma.Decimal(1000),
        status: 'Approved',
        isDeducted: false,
        requestedAt: inMonth,
      },
    });
    const advB = await prisma.cashAdvance.create({
      data: {
        employeeId: b.id,
        amount: new Prisma.Decimal(1000),
        status: 'Approved',
        isDeducted: false,
        requestedAt: inMonth,
      },
    });

    await publishPayroll(MONTH, { employeeId: a.id });
    expect((await prisma.cashAdvance.findUnique({ where: { id: advA.id } }))?.isDeducted).toBe(
      true,
    );
    expect((await prisma.cashAdvance.findUnique({ where: { id: advB.id } }))?.isDeducted).toBe(
      false,
    );

    const again = await publishPayroll(MONTH, { employeeId: a.id });
    expect(again.published).toHaveLength(0); // already Published — skipped
  });
});

describe('payrollRowDetail', () => {
  beforeEach(reset);

  it('returns a serialized VM (no Decimal) whose lines reconcile to net', async () => {
    const emp = await makeEmployee({ baseSalary: 20000, hasSso: true });
    await prisma.attendance.create({
      data: {
        employeeId: emp.id,
        date: inMonth,
        type: 'Absent',
        source: 'Manual',
        createdById: uid(),
      },
    });
    await prisma.payrollAdjustment.create({
      data: {
        employeeId: emp.id,
        kind: 'Income',
        reason: 'ค่าคอม',
        amount: new Prisma.Decimal(1000),
        startMonth: MONTH,
        endMonth: MONTH,
      },
    });

    const detail = await payrollRowDetail(MONTH, emp.id);
    expect(detail).not.toBeNull();
    if (!detail) return;
    expect(typeof detail.netPay).toBe('string'); // serialized
    expect(detail.adjustments).toEqual([{ reason: 'ค่าคอม', kind: 'Income', amount: '1000.00' }]);
    expect(detail.breakdown.sso.applied).toBe('750.00');
    // Day rate = 20000/30 = 666.666..., rounded to 2dp = 666.67
    expect(detail.breakdown.attendance.absent.money).toBe('666.67');
    // 20000 + 1000 - 750(sso) - 666.67(absent) = 19583.33
    expect(detail.netPay).toBe('19583.33');
  });

  it('returns null when the employee has no computable row', async () => {
    expect(await payrollRowDetail(MONTH, uid())).toBeNull();
  });

  it('populates leaveDeductions when an over-quota DeductPay leave is swept', async () => {
    // Mirrors the fixture from publishPayroll tests: baseSalary 20 000,
    // leaveType with DeductPay, entitlement 0 granted (every charged minute is
    // over quota), one 420-min (full-day) leave → rate = 20000/30/420 = ฿1.587…/min,
    // 420 over-quota min rounds to ฿666.67.
    const emp = await makeEmployee({ baseSalary: 20_000 });
    const leaveType = await prisma.leaveType.create({
      data: { name: `LT-${uid().slice(0, 8)}`, overQuotaPolicy: 'DeductPay', annualQuota: 3 },
    });
    await prisma.leaveEntitlement.create({
      data: {
        employeeId: emp.id,
        leaveTypeId: leaveType.id,
        periodYear: 2026,
        grantedMinutes: 0,
        carryoverMinutes: 0,
        adjustmentMinutes: 0,
      },
    });
    await prisma.leaveRequest.create({
      data: {
        employeeId: emp.id,
        leaveTypeId: leaveType.id,
        startDate: inMonth,
        endDate: inMonth,
        reason: 'over quota',
        status: 'Approved',
        chargedMinutes: 420,
      },
    });

    const detail = await payrollRowDetail(MONTH, emp.id);
    expect(detail).not.toBeNull();
    if (!detail) return;

    expect(detail.leaveDeductions).toHaveLength(1);
    const [leaveLine] = detail.leaveDeductions;
    expect(leaveLine).toBeDefined();
    if (!leaveLine) return;
    expect(leaveLine.overMinutes).toBe(420);
    expect(leaveLine.deduct).toMatch(/^\d+\.\d{2}$/);
    expect(leaveLine.deduct).toBe('666.67');
    expect(detail.deductLeave).toBe('666.67');
  });
});

describe('payrollRowDetailRaw', () => {
  beforeEach(reset);

  it('returns numeric buckets + line sources for a draft employee', async () => {
    const emp = await makeEmployee({ baseSalary: 20000, hasSso: true });
    await prisma.attendance.create({
      data: {
        employeeId: emp.id,
        date: inMonth,
        type: 'Absent',
        durationMinutes: null,
        source: 'Manual',
        createdById: uid(),
      },
    });
    await prisma.payrollAdjustment.create({
      data: {
        employeeId: emp.id,
        kind: 'Income',
        reason: 'ค่าคอม',
        amount: new Prisma.Decimal(1000),
        startMonth: MONTH,
        endMonth: MONTH,
      },
    });

    const raw = await payrollRowDetailRaw(MONTH, emp.id);
    expect(raw).not.toBeNull();
    if (!raw) return;
    expect(typeof raw.buckets.netPay).toBe('number');
    expect(raw.buckets.deductSso).toBe(750);
    expect(raw.attendance.absent).toBe(1);
    expect(raw.incomeAdjustments).toEqual([
      { id: expect.any(String), reason: 'ค่าคอม', amount: 1000 },
    ]);
    // allowanceLabel joined the raw employee in 0042/30005ef so the draft slip
    // can name the allowance line; null here because this fixture has none.
    expect(raw.employee).toEqual({
      salaryType: 'Monthly',
      baseSalary: 20000,
      allowanceLabel: null,
    });
    expect(raw.config.ssoRate).toBe(0.05);
    // 20000 + 1000 - 750(sso) - 666.67(absent, day rate = 20000/30) = 19583.33
    expect(raw.buckets.netPay).toBe(19583.33);
  });

  it('returns null when no computable row exists', async () => {
    expect(await payrollRowDetailRaw(MONTH, uid())).toBeNull();
  });
});

describe('runPayrollDraft — position allowance (0042)', () => {
  it('freezes the allowance onto its own Payroll column and into net pay', async () => {
    const emp = await makeEmployee({
      baseSalary: 13_500,
      hasSso: true,
      allowanceLabel: 'เงินประจำตำแหน่ง',
      allowanceAmount: 3_000,
    });

    await runPayrollDraft(MONTH);

    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(Number(row.incomeBase)).toBe(13_500);
    expect(Number(row.incomeAllowance)).toBe(3_000);
    // 13,500 base + 3,000 allowance − 675 SSO. The allowance is paid in full and
    // the SSO is computed on base ALONE — 675, not 825 (§A0.1).
    expect(Number(row.deductSso)).toBe(675);
    expect(Number(row.netPay)).toBe(15_825);
  });

  it('an employee with no allowance is unaffected', async () => {
    const emp = await makeEmployee({ baseSalary: 13_500, hasSso: true });

    await runPayrollDraft(MONTH);

    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(Number(row.incomeAllowance)).toBe(0);
    expect(Number(row.netPay)).toBe(12_825);
  });
});

describe('runPayrollDraft — leave deduction cap (0044)', () => {
  // The deduction is DERIVED for unswept rows (computeLiveLeaveCharges), so a
  // seeded deductAmount is ignored — the debt has to be driven by chargedMinutes
  // against a zero-quota leave type. At a 20,000 monthly salary the rate is
  // 20000 / 30 workingDays / 420 stdDayMinutes = ฿1.587302/min, so:
  //     9,450 min -> ฿15,000      630 min -> ฿1,000
  /** An over-quota leave debt of `minutes` charged minutes, approved, unswept. */
  async function seedLeaveDebt(employeeId: string, minutes: number) {
    const type = await prisma.leaveType.create({
      data: {
        name: `ลากิจ-${uid().slice(0, 8)}`,
        annualQuota: 0,
        overQuotaPolicy: 'DeductPay',
      },
    });
    return prisma.leaveRequest.create({
      data: {
        employeeId,
        leaveTypeId: type.id,
        startDate: new Date('2026-05-04T00:00:00.000Z'),
        endDate: new Date('2026-05-04T00:00:00.000Z'),
        unit: 'FullDay',
        reason: 'ทดสอบ',
        status: 'Approved',
        reviewedAt: new Date('2026-05-04T02:00:00.000Z'),
        chargedMinutes: minutes,
      },
    });
  }

  it('collects only the capped share, and does NOT stamp the request as paid', async () => {
    // 20,000 salary, 30% cap = 6,000/month against a 15,000 debt.
    const emp = await makeEmployee({ baseSalary: 20_000 });
    const req = await seedLeaveDebt(emp.id, 9_450); // ฿15,000 of debt
    await prisma.payrollConfig.updateMany({ data: { leaveDeductMaxPercent: 30 } });

    await runPayrollDraft(MONTH);
    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });

    expect(Number(row.deductLeave)).toBe(6_000);
    // Positive net is the entire point — uncapped this would be 20,000 − 15,000.
    expect(Number(row.netPay)).toBeGreaterThan(0);

    const after = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: req.id } });
    // NOT stamped: a partially collected request must stay sweepable, or the
    // remaining 9,000 is silently forgiven.
    expect(after.deductedInPayrollId).toBeNull();
  });

  it('with the cap off, collects the whole debt in one month (prior behaviour)', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000 });
    await seedLeaveDebt(emp.id, 9_450); // ฿15,000 of debt
    await prisma.payrollConfig.updateMany({ data: { leaveDeductMaxPercent: 0 } });

    await runPayrollDraft(MONTH);
    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    // 0 means NO cap, not "collect nothing".
    expect(Number(row.deductLeave)).toBe(15_000);
  });

  it('a debt smaller than the cap is collected whole', async () => {
    const emp = await makeEmployee({ baseSalary: 20_000 });
    await seedLeaveDebt(emp.id, 630); // ฿1,000 of debt
    await prisma.payrollConfig.updateMany({ data: { leaveDeductMaxPercent: 30 } });

    await runPayrollDraft(MONTH);
    const row = await prisma.payroll.findFirstOrThrow({
      where: { employeeId: emp.id, month: MONTH },
    });
    expect(Number(row.deductLeave)).toBe(1_000);
  });
});

describe('first month and overtime', () => {
  const draft = (employeeId: string) =>
    prisma.payroll.findFirstOrThrow({ where: { employeeId, month: MONTH } });

  it('cuts the days before the start date only once the switch covers the hire', async () => {
    const emp = await makeEmployee({ baseSalary: 12_000 });
    await prisma.employee.update({
      where: { id: emp.id },
      data: { hiredAt: new Date('2026-06-05') },
    });

    await runPayrollDraft(MONTH);
    expect(Number((await draft(emp.id)).incomeBase)).toBe(12_000); // off by default

    await prisma.payrollConfig.updateMany({
      data: { firstMonthProrationFrom: new Date('2026-06-06') },
    });
    await runPayrollDraft(MONTH);
    expect(Number((await draft(emp.id)).incomeBase)).toBe(12_000); // hired before the switch

    await prisma.payrollConfig.updateMany({
      data: { firstMonthProrationFrom: new Date('2026-06-01') },
    });
    await runPayrollDraft(MONTH);
    const row = await draft(emp.id);
    expect(Number(row.incomeBase)).toBe(10_400); // 12000 − 4 × 400
    expect(Number(row.netPay)).toBe(10_400);
  });

  it('pays approved OT as its own line and survives publishing', async () => {
    const emp = await makeEmployee({ baseSalary: 12_000 });
    const entry = (status: 'Approved' | 'Rejected', amount: number, day: string) =>
      prisma.overtimeEntry.create({
        data: {
          employeeId: emp.id,
          date: new Date(`${day}T00:00:00.000Z`),
          minutes: 120,
          rateType: 'Legal',
          computedAmount: new Prisma.Decimal(amount),
          status,
          createdById: uid(),
        },
      });
    await entry('Approved', 150, '2026-06-10');
    await entry('Rejected', 999, '2026-06-11');
    await entry('Approved', 777, '2026-08-10'); // another period

    await runPayrollDraft(MONTH);
    let row = await draft(emp.id);
    expect(Number(row.incomeOt)).toBe(150);
    expect(Number(row.netPay)).toBe(12_150);

    await publishPayroll(MONTH, { today: '2026-07-01' });
    row = await draft(emp.id);
    expect(row.status).toBe('Published');
    expect(Number(row.incomeOt)).toBe(150);
  });
});

describe('leavers', () => {
  it('drops a leaver’s draft from the payroll list but keeps a published slip', async () => {
    const drafted = await makeEmployee({ baseSalary: 20_000 });
    const paid = await makeEmployee({ baseSalary: 20_000 });
    const active = await makeEmployee({ baseSalary: 20_000 });
    await runPayrollDraft(MONTH);
    await publishPayroll(MONTH, { employeeId: paid.id, today: '2026-07-01' });
    await prisma.employee.updateMany({
      where: { id: { in: [drafted.id, paid.id] } },
      data: { status: 'Archived', archivedAt: new Date() },
    });

    const rows = await prisma.payroll.findMany({
      where: { month: MONTH, ...WITHOUT_LEAVER_DRAFTS },
    });
    expect(rows.map((r) => r.employeeId).sort()).toEqual([paid.id, active.id].sort());
  });
});
