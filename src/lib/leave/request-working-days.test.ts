import { describe, expect, it } from 'vitest';
import { leaveRequestWorkingDays } from './request-working-days';

const d = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);
const cfg = {
  morningStart: '09:00',
  morningEnd: '12:00',
  afternoonStart: '13:00',
  afternoonEnd: '18:00',
};
// Mon 2026-04-20 – Sat 2026-04-25, for a Mon/Wed/Fri worker. A full day is 480.
const req = {
  status: 'Pending',
  startDate: d('2026-04-20'),
  endDate: d('2026-04-25'),
  unit: 'FullDay' as const,
  startTime: null,
  endTime: null,
  chargedMinutes: null as number | null,
  employee: {
    branchId: 'b1',
    workSchedule: { days: [{ dayOfWeek: 1 }, { dayOfWeek: 3 }, { dayOfWeek: 5 }] },
  },
};

describe('leaveRequestWorkingDays', () => {
  it('counts a pending request by the schedule', () => {
    expect(leaveRequestWorkingDays(req, [], cfg)).toBe(3);
  });

  it('shows an approved request at what it was charged, even if the schedule changed since', () => {
    const r = { ...req, status: 'Approved', chargedMinutes: 6 * 480 };
    expect(leaveRequestWorkingDays(r, [], cfg)).toBe(6);
  });

  it('recounts an approved request whose charge is missing or no longer whole days', () => {
    expect(leaveRequestWorkingDays({ ...req, status: 'Approved' }, [], cfg)).toBe(3);
    const r = { ...req, status: 'Approved', chargedMinutes: 1000 };
    expect(leaveRequestWorkingDays(r, [], cfg)).toBe(3);
  });

  it('leaves out a closure of the home branch only', () => {
    const closed = (branchIds: string[]) => [{ date: d('2026-04-22'), branchIds }];
    expect(leaveRequestWorkingDays(req, closed(['b1']), cfg)).toBe(2);
    expect(leaveRequestWorkingDays(req, closed(['b2']), cfg)).toBe(3);
  });
});
