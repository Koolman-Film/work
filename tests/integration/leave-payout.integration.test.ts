import { Prisma } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db/prisma';
import {
  getOrSeedEntitlements,
  lockEntitlement,
  remainingByTypeForEmployee,
  remainingByTypeForEmployees,
} from '@/lib/leave/balance';
import { payrollRowDetail, publishPayroll, runPayrollDraft } from '@/lib/payroll/run';
import { getPayslipDocument } from '@/lib/payslip/document';
import { buildPreviewPayslipDocument } from '@/lib/payslip/preview';

/** Unused leave paid out on the December slip (src/lib/payroll/leave-payout.ts). */

const DEC = '2026-12';
const AFTER = { today: '2027-01-02' };
const DAY = 480;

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
  // 09:00–12:00 + 13:00–18:00 = an 8-hour day.
  await prisma.leaveConfig.create({ data: { afternoonEnd: '18:00' } });
}

/** ฿12,000 a month: ฿400 a day. */
async function makeEmployee(status: 'Active' | 'Archived' = 'Active') {
  const user = await prisma.user.create({ data: {} });
  const branch = await prisma.branch.create({ data: { name: `B-${crypto.randomUUID()}` } });
  return prisma.employee.create({
    data: {
      userId: user.id,
      firstName: 'Test',
      lastName: 'Worker',
      branchId: branch.id,
      salaryType: 'Monthly',
      baseSalary: new Prisma.Decimal(12_000),
      hasSso: true,
      status,
      hiredAt: new Date('2025-01-01'),
    },
  });
}

const makeType = (payoutUnused: boolean, annualQuota: number | null = 6) =>
  prisma.leaveType.create({
    data: { name: `T-${crypto.randomUUID()}`, annualQuota, payoutUnused, overQuotaPolicy: 'Block' },
  });

const grant = (employeeId: string, leaveTypeId: string, days: number) =>
  prisma.leaveEntitlement.create({
    data: { employeeId, leaveTypeId, periodYear: 2026, grantedMinutes: days * DAY },
  });

const takeLeave = (employeeId: string, leaveTypeId: string, day: string, days = 1) =>
  prisma.leaveRequest.create({
    data: {
      employeeId,
      leaveTypeId,
      startDate: new Date(day),
      endDate: new Date(day),
      chargedMinutes: days * DAY,
      reason: 'test',
      status: 'Approved',
      reviewedAt: new Date(),
    },
  });

const slip = (employeeId: string, month = DEC) =>
  prisma.payroll.findFirstOrThrow({ where: { employeeId, month } });

beforeEach(reset);
afterAll(async () => {
  await reset();
  await prisma.$disconnect();
});

describe('unused leave payout', () => {
  it('pays nothing while the switch is off', async () => {
    const emp = await makeEmployee();
    const type = await makeType(false);
    await grant(emp.id, type.id, 6);
    await runPayrollDraft(DEC);
    expect(Number((await slip(emp.id)).incomeLeavePayout)).toBe(0);
    await publishPayroll(DEC, AFTER);
    expect(await prisma.leavePayout.count()).toBe(0);
  });

  it('pays the remaining days in December only, outside social security', async () => {
    const emp = await makeEmployee();
    const type = await makeType(true);
    const other = await makeType(false);
    await grant(emp.id, type.id, 6);
    await grant(emp.id, other.id, 3);
    await takeLeave(emp.id, type.id, '2026-05-04', 2);
    // Approved but after the cut-off: spoken for, so not paid.
    await takeLeave(emp.id, type.id, '2026-12-30', 0.5);

    await runPayrollDraft('2026-11');
    expect(Number((await slip(emp.id, '2026-11')).incomeLeavePayout)).toBe(0);

    await runPayrollDraft(DEC);
    const row = await slip(emp.id);
    expect(Number(row.incomeLeavePayout)).toBe(1_400); // 3.5 × 400
    expect(Number(row.deductSso)).toBe(600); // 5% of the salary alone
    expect(Number(row.netPay)).toBe(12_800);

    const detail = await payrollRowDetail(DEC, emp.id);
    expect(detail?.leavePayouts).toEqual([
      { leaveTypeName: type.name, days: 3.5, perDay: '400.00', amount: '1400.00' },
    ]);
  });

  it('uses the balance up on publish and shows the same slip before and after', async () => {
    const emp = await makeEmployee();
    const type = await makeType(true);
    await grant(emp.id, type.id, 4);
    await runPayrollDraft(DEC);
    // A draft pays nobody, so the balance must still be there.
    expect((await remainingByTypeForEmployee(emp.id, 2026))[type.id]).toBe(4 * DAY);
    const preview = await buildPreviewPayslipDocument(DEC, emp.id);

    await publishPayroll(DEC, AFTER);
    const final = await getPayslipDocument(emp.id, DEC);
    expect(final?.income).toEqual(preview?.income);
    expect(final?.income.lines).toContainEqual(
      expect.objectContaining({ labelKey: 'income.leavePayout', vars: { days: 4 }, amount: 1_600 }),
    );

    // Every balance reader agrees there is nothing left to take.
    expect((await remainingByTypeForEmployee(emp.id, 2026))[type.id]).toBe(0);
    expect((await remainingByTypeForEmployees([emp.id], 2026))[emp.id]?.[type.id]).toBe(0);
    const [ent] = await getOrSeedEntitlements(emp.id, 2026);
    expect(ent).toMatchObject({ paidOutMinutes: 4 * DAY, penaltyMinutes: 0, remainingMinutes: 0 });
    // Next year is untouched.
    expect((await remainingByTypeForEmployee(emp.id, 2027))[type.id]).toBe(6 * DAY);

    // Publishing again pays nothing more.
    await publishPayroll(DEC, AFTER);
    expect(await prisma.leavePayout.count()).toBe(1);
    expect(Number((await slip(emp.id)).incomeLeavePayout)).toBe(1_600);
  });

  it('skips leavers, overdrawn or unlimited balances, and people with no balance set', async () => {
    const type = await makeType(true);
    const unlimited = await makeType(true, null);
    const left = await makeEmployee('Archived');
    await grant(left.id, type.id, 6);
    const overdrawn = await makeEmployee();
    await grant(overdrawn.id, type.id, 1);
    await takeLeave(overdrawn.id, type.id, '2026-05-04', 2);
    await prisma.leaveEntitlement.create({
      data: { employeeId: overdrawn.id, leaveTypeId: unlimited.id, periodYear: 2026 },
    });
    const unset = await makeEmployee();

    await runPayrollDraft(DEC);
    expect(await prisma.payroll.count({ where: { employeeId: left.id } })).toBe(0);
    expect(Number((await slip(overdrawn.id)).incomeLeavePayout)).toBe(0);
    expect(Number((await slip(unset.id)).incomeLeavePayout)).toBe(0);
  });

  it('waits for an approval in flight instead of paying a day being taken', async () => {
    const emp = await makeEmployee();
    const type = await makeType(true);
    await grant(emp.id, type.id, 4);

    let publishing: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(async (tx) => {
      await lockEntitlement(tx, emp.id, type.id, 2026);
      publishing = publishPayroll(DEC, AFTER);
      // Give the publish time to reach the lock and block on it.
      await new Promise((r) => setTimeout(r, 400));
      await tx.leaveRequest.create({
        data: {
          employeeId: emp.id,
          leaveTypeId: type.id,
          startDate: new Date('2026-12-30'),
          endDate: new Date('2026-12-30'),
          chargedMinutes: DAY,
          reason: 'test',
          status: 'Approved',
        },
      });
    });
    await publishing;
    expect(Number((await slip(emp.id)).incomeLeavePayout)).toBe(1_200); // 3 days, not 4
  });
});
