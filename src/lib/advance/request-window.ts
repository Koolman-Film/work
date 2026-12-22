/**
 * The days of the month on which employees may ask for a cash advance
 * ("กดเบิกได้ตั้งแต่วันที่ 5 – 26"), both ends included. Null = no restriction.
 *
 * Separate from the cut-off blackout (blackout.ts): that one moves with the
 * payroll cut-off, this one is a fixed pair of calendar days.
 */
export type AdvanceRequestWindow = { from: number; to: number };

const isDay = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 31;

/** The configured window, or null when off. A half-filled or reversed pair
 *  counts as off: a bad setting must not lock everyone out. */
export function advanceRequestWindow(
  cfg: { advanceFromDay: number | null; advanceToDay: number | null } | null,
): AdvanceRequestWindow | null {
  if (!cfg) return null;
  const { advanceFromDay: from, advanceToDay: to } = cfg;
  return isDay(from) && isDay(to) && from <= to ? { from, to } : null;
}

/** `todayYmd` is the Bangkok calendar date, YYYY-MM-DD. */
export function isInsideRequestWindow(
  todayYmd: string,
  window: AdvanceRequestWindow | null,
): boolean {
  if (!window) return true;
  const day = Number(todayYmd.slice(8, 10));
  return day >= window.from && day <= window.to;
}
