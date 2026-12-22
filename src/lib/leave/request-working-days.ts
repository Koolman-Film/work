import { WORK_DAYS_SELECT, workDowsOf } from '@/lib/attendance/schedule';
import { holidayDatesForBranch, type ScopedHoliday } from './holiday-scope';
import { type LeaveUnit, type LeaveUnitConfig, segmentFor } from './units';
import { workingDaysIn } from './working-days';

/** Prisma `select` (on Employee) for what decides a person's leave days. */
export const LEAVE_DAYS_EMPLOYEE_SELECT = { branchId: true, ...WORK_DAYS_SELECT } as const;

type Request = {
  status: string;
  startDate: Date;
  endDate: Date;
  unit: LeaveUnit;
  startTime: string | null;
  endTime: string | null;
  chargedMinutes: number | null;
  employee: {
    branchId: string;
    workSchedule: { days: ReadonlyArray<{ dayOfWeek: number }> } | null;
  };
};

/**
 * Working days to show for one leave request.
 *
 * An approved request shows the days it was actually charged: the employee's
 * schedule (or a holiday) may have changed since, and the balance has not.
 * Everything else counts by today's schedule and holidays, as approval would.
 */
export function leaveRequestWorkingDays(
  r: Request,
  holidays: readonly ScopedHoliday[],
  cfg: LeaveUnitConfig,
): number {
  if (r.status === 'Approved' && r.chargedMinutes !== null) {
    const perDay = segmentFor(r.unit, cfg, r.startTime, r.endTime)?.minutes ?? 0;
    const days = perDay > 0 ? r.chargedMinutes / perDay : 0;
    // Not whole when the company's hours were changed since; recount instead.
    if (days > 0 && Number.isInteger(days)) return days;
  }
  return workingDaysIn({
    startDate: r.startDate,
    endDate: r.endDate,
    holidays: holidayDatesForBranch(holidays, r.employee.branchId),
    workDows: workDowsOf(r.employee),
  }).length;
}
