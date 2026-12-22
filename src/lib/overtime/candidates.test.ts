import { beforeEach, describe, expect, it, vi } from 'vitest';

const attendance = vi.fn();
const holidays = vi.fn(async () => [] as unknown[]);
vi.mock('@/lib/db/prisma', () => ({
  prisma: {
    attendance: { findMany: () => attendance() },
    overtimeEntry: { findMany: async () => [] },
    payrollConfig: { findFirst: async () => ({ otThresholdMinutes: 60 }) },
    holiday: { findMany: () => holidays() },
  },
}));
vi.mock('@/lib/leave/leave-config', () => ({
  getLeaveConfig: async () => ({
    morningStart: '09:00',
    morningEnd: '12:00',
    afternoonStart: '13:00',
    afternoonEnd: '18:00',
  }),
}));

import { getOtCandidates } from './candidates';

const MON_SAT = [1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
  dayOfWeek,
  startTime: '09:00',
  endTime: '18:00',
}));

/** A check-in row; times are Bangkok wall clock. */
function row(date: string, clockIn: string, clockOut: string, over: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    employeeId: 'e1',
    source: 'Liff',
    date: new Date(`${date}T00:00:00.000Z`),
    clockInAt: new Date(`${date}T${clockIn}+07:00`),
    clockOutAt: new Date(`${date}T${clockOut}+07:00`),
    employee: {
      branchId: 'b1',
      firstName: 'ก',
      lastName: 'ข',
      nickname: null,
      defaultOtRateType: null,
      defaultOtRatePerHour: null,
      defaultOtMultiplier: null,
      workSchedule: { days: MON_SAT },
    },
    ...over,
  };
}
const list = async (...rows: unknown[]) => {
  attendance.mockResolvedValue(rows);
  return getOtCandidates({ ym: '2026-12' }, 'all');
};

describe('getOtCandidates', () => {
  beforeEach(() => holidays.mockResolvedValue([]));

  it('lists a real late check-out on a workday', async () => {
    const [c] = await list(row('2026-12-21', '08:55:00', '20:00:12'));
    expect(c).toMatchObject({ isHoliday: false, minutesOver: 120, holidayWorkMinutes: 0 });
  });

  it('never lists a workday closed by the 22:00 job', async () => {
    expect(await list(row('2026-12-21', '08:55:00', '22:00:00.000'))).toEqual([]);
  });

  it('keeps a real 22:00 tap and an admin-keyed 22:00', async () => {
    expect(await list(row('2026-12-21', '08:55:00', '22:00:31'))).toHaveLength(1);
    expect(
      await list(row('2026-12-21', '08:55:00', '22:00:00.000', { source: 'Manual' })),
    ).toHaveLength(1);
  });

  it('lists a Sunday shift as a holiday, split at normal hours', async () => {
    const [c] = await list(row('2026-12-20', '09:00:05', '20:00:10'));
    expect(c).toMatchObject({ isHoliday: true, holidayWorkMinutes: 480, minutesOver: 120 });
  });

  it('suggests only normal hours when a holiday check-out was forgotten', async () => {
    const [c] = await list(row('2026-12-20', '09:00:05', '22:00:00.000'));
    expect(c).toMatchObject({ forgotCheckOut: true, holidayWorkMinutes: 480, minutesOver: 0 });
  });

  it('treats a public holiday on a scheduled weekday as a holiday', async () => {
    holidays.mockResolvedValue([{ date: new Date('2026-12-10T00:00:00.000Z'), branchIds: [] }]);
    const [c] = await list(row('2026-12-10', '09:00:00', '18:00:30'));
    expect(c).toMatchObject({ isHoliday: true, holidayWorkMinutes: 480, minutesOver: 0 });
  });

  it('does not guess a day off for someone without a schedule', async () => {
    const r = row('2026-12-20', '09:00:00', '18:00:30');
    r.employee.workSchedule = null as never;
    expect(await list(r)).toEqual([]);
  });
});
