/**
 * First-month proration: someone hired mid-month is not paid for the days
 * before they started.
 *
 * Counted by CALENDAR month, not by the cut-off window. The salary is for the
 * calendar month (paid at month-end); the cut-off only decides which attendance
 * lands on which slip. This is how the admins keyed it by hand before the
 * feature existed: hired on the 19th = "หักวันเข้างาน 18 วัน".
 */

/** Longer than any divisor, so "had not started yet" always reaches ฿0. */
const WHOLE_MONTH = 31;

/** Days of `month` (YYYY-MM) to take off the base salary. 0 = full salary. */
export function firstMonthDaysOff(args: {
  /** Hire date, YYYY-MM-DD. */
  hiredYmd: string;
  month: string;
  /** `PayrollConfig.firstMonthProrationFrom` as YYYY-MM-DD; null = off. */
  from: string | null;
}): number {
  const { hiredYmd, month, from } = args;
  if (!from || hiredYmd < from) return 0;
  const hiredMonth = hiredYmd.slice(0, 7);
  if (hiredMonth < month) return 0;
  if (hiredMonth > month) return WHOLE_MONTH;
  return Number(hiredYmd.slice(8, 10)) - 1;
}
