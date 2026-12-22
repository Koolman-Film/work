/**
 * Leave follows the employee's own WorkSchedule, end to end: approving writes
 * one OnLeave row (and charges one day) per day they actually work, and a
 * partial leave is only possible on one of those days.
 */
import { Prisma } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db/prisma';

const actor: { id: string } = { id: '00000000-0000-0000-0000-000000000000' };

vi.mock('@/lib/auth/check-permission', () => ({
  requirePermission: vi.fn(async () => ({ user: actor, authUserId: actor.id, tier: 'Admin' })),
  getUserAssignments: vi.fn(async () => [
    {
      branchId: null,
      role: {
        id: 'test-superadmin',
        key: 'superadmin',
        name: 'Superadmin',
        permissions: [],
        isSuperadmin: true,
        archivedAt: null,
      },
    },
  ]),
}));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => ({ get: () => null })) }));
vi.mock('@/lib/inngest/events', () => ({ sendNotification: vi.fn(async () => undefined) }));

import { adminCreateLeaveRequest, approveLeaveRequest } from '@/lib/leave/admin';

const uid = () => crypto.randomUUID().slice(0, 8);

beforeEach(async () => {
  if (!(await prisma.payrollConfig.findFirst())) {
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
  }
  if (!(await prisma.leaveConfig.findFirst())) await prisma.leaveConfig.create({ data: {} });
  actor.id = (await prisma.user.create({ data: {} })).id;
});
afterAll(() => prisma.$disconnect());

async function setup(dows: number[] | null) {
  const user = await prisma.user.create({ data: {} });
  const branch = await prisma.branch.create({ data: { name: `B-${uid()}` } });
  const schedule = dows
    ? await prisma.workSchedule.create({
        data: {
          name: `S-${uid()}`,
          days: {
            create: dows.map((dayOfWeek) => ({ dayOfWeek, startTime: '09:00', endTime: '18:00' })),
          },
        },
      })
    : null;
  const employee = await prisma.employee.create({
    data: {
      userId: user.id,
      firstName: 'Test',
      lastName: 'Worker',
      branchId: branch.id,
      salaryType: 'Monthly',
      baseSalary: new Prisma.Decimal(20_000),
      status: 'Active',
      hiredAt: new Date('2026-01-01'),
      workScheduleId: schedule?.id ?? null,
    },
  });
  const type = await prisma.leaveType.create({
    data: { name: `L-${uid()}`, annualQuota: 10, allowFullDay: true, allowHalfDay: true },
  });
  return { employee, type };
}

/** Approve Mon 2026-07-06 – Sun 2026-07-12 and return the leave dates. */
async function approveWeek(dows: number[] | null) {
  const { employee, type } = await setup(dows);
  const req = await prisma.leaveRequest.create({
    data: {
      employeeId: employee.id,
      leaveTypeId: type.id,
      startDate: new Date('2026-07-06'),
      endDate: new Date('2026-07-12'),
      unit: 'FullDay',
      reason: 'ทดสอบ',
      status: 'Pending',
    },
  });
  const res = await approveLeaveRequest({ leaveRequestId: req.id, note: 'ทดสอบ' });
  expect(res.ok).toBe(true);
  const rows = await prisma.attendance.findMany({
    where: { leaveRequestId: req.id, type: 'OnLeave' },
    orderBy: { date: 'asc' },
  });
  const after = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: req.id } });
  return {
    dates: rows.map((r) => r.date.toISOString().slice(8, 10)),
    charged: after.chargedMinutes ?? 0,
  };
}

describe('leave follows the work schedule', () => {
  it('charges a week off by the days worked: Mon/Wed/Fri, Tue–Sun, Mon–Sat, no schedule', async () => {
    const monSat = await approveWeek([1, 2, 3, 4, 5, 6]);
    expect(monSat.dates).toEqual(['06', '07', '08', '09', '10', '11']);
    const day = monSat.charged / 6;

    expect(await approveWeek(null)).toEqual(monSat);
    expect(await approveWeek([1, 3, 5])).toEqual({
      dates: ['06', '08', '10'],
      charged: 3 * day,
    });
    expect(await approveWeek([0, 2, 3, 4, 5, 6])).toEqual({
      dates: ['07', '08', '09', '10', '11', '12'],
      charged: 6 * day,
    });
  });

  it('allows a half day on a working Sunday and refuses one on a day off', async () => {
    const { employee, type } = await setup([0, 2, 3, 4, 5, 6]);
    const half = (date: string) =>
      adminCreateLeaveRequest({
        employeeId: employee.id,
        leaveTypeId: type.id,
        startDate: date,
        endDate: date,
        reason: 'ทดสอบ',
        unit: 'HalfMorning',
      });
    expect((await half('2026-07-12')).ok).toBe(true); // Sunday, works
    expect(await half('2026-07-06')).toMatchObject({ ok: false, code: 'bad-segment' }); // Monday, off
  });
});
