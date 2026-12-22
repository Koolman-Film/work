/**
 * "ลาล่วงหน้าอย่างน้อย N วัน": the earliest day an employee may ask for, given
 * the leave type's notice. Null/0 = no rule. Admins filing on someone's behalf
 * are not held to it.
 */
export function earliestStartYmd(todayYmd: string, minNoticeDays: number | null): string | null {
  if (!minNoticeDays) return null;
  const d = new Date(`${todayYmd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + minNoticeDays);
  return d.toISOString().slice(0, 10);
}

/** True when `startYmd` is too soon. Dates are Bangkok days, YYYY-MM-DD. */
export function isShortNotice(
  startYmd: string,
  todayYmd: string,
  minNoticeDays: number | null,
): boolean {
  const earliest = earliestStartYmd(todayYmd, minNoticeDays);
  return earliest !== null && startYmd < earliest;
}
