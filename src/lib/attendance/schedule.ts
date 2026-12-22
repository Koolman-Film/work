/**
 * Per-employee "is today a working day for them?" — the missing link between
 * the company-wide working-week rule and each employee's WorkSchedule.
 *
 * Used by every "who's expected to check in today" surface (live board,
 * late-check cron, dashboard KPI) so an employee scheduled off today (e.g. a
 * Mon/Wed/Fri worker on a Saturday) isn't flagged as ยังไม่เช็คอิน.
 *
 * Pure + dependency-free.
 */

/**
 * @param scheduleDows The employee's WorkScheduleDay.dayOfWeek values
 *   (0=Sun … 6=Sat), or null/empty when no schedule is assigned.
 * @param dow Day-of-week of the date in question (0=Sun … 6=Sat) — use
 *   `getUTCDay()` on the UTC-midnight @db.Date so it reads the Bangkok weekday.
 * @param hasHoliday True if that date is a company Holiday.
 */
export function isScheduledWorkday(
  scheduleDows: ReadonlyArray<number> | null | undefined,
  dow: number,
  hasHoliday: boolean,
): boolean {
  if (hasHoliday) return false;
  if (scheduleDows && scheduleDows.length > 0) return scheduleDows.includes(dow);
  // No schedule assigned → fall back to the company default working week
  // (Mon–Sat; Sunday is the company's closed day — see working-days.ts).
  return dow !== 0;
}

/** Prisma `select` (on Employee) for the days a person works. */
export const WORK_DAYS_SELECT = {
  workSchedule: { select: { days: { select: { dayOfWeek: true } } } },
} as const;

/** Days of the week a person works, or null when they have no schedule. */
export function workDowsOf(e: {
  workSchedule?: { days: ReadonlyArray<{ dayOfWeek: number }> } | null;
}): number[] | null {
  return e.workSchedule ? e.workSchedule.days.map((d) => d.dayOfWeek) : null;
}

/**
 * True if this person's shift on `dow` begins only after `atMin` (minutes since
 * midnight, late allowance included), so at that time they are not late yet.
 * False when the day has no known start time.
 */
export function shiftStartsAfter(
  schedule:
    | {
        lateToleranceMin: number;
        days: ReadonlyArray<{ dayOfWeek: number; startTime: string }>;
      }
    | null
    | undefined,
  dow: number,
  atMin: number,
): boolean {
  const day = schedule?.days.find((d) => d.dayOfWeek === dow);
  if (!schedule || !day) return false;
  const [h = 0, m = 0] = day.startTime.split(':').map(Number);
  return h * 60 + m + schedule.lateToleranceMin > atMin;
}
