/**
 * Which of the two check-in buttons is big, small or finished.
 *
 * Both are always on screen, in the same places. The one the employee needs now
 * is big: check-in until they have checked in, check-out from midday. A morning
 * check-out stays possible (half days) but is small and asks first, because
 * that is where the mis-taps happen.
 */
export type CheckInButtons = {
  checkIn: 'big' | 'done';
  /** locked: check in first. small: asks to confirm. */
  checkOut: 'locked' | 'small' | 'big' | 'done';
};

const MIDDAY_HOUR = 12;

export function checkInButtons({
  hasCheckedIn,
  hasCheckedOut,
  bangkokHour,
}: {
  hasCheckedIn: boolean;
  hasCheckedOut: boolean;
  bangkokHour: number;
}): CheckInButtons {
  if (!hasCheckedIn) return { checkIn: 'big', checkOut: 'locked' };
  if (hasCheckedOut) return { checkIn: 'done', checkOut: 'done' };
  return { checkIn: 'done', checkOut: bangkokHour >= MIDDAY_HOUR ? 'big' : 'small' };
}

/** Hour of the day in Bangkok (UTC+7, no DST), 0–23. */
export function bangkokHourOf(now: Date): number {
  return (now.getUTCHours() + 7) % 24;
}
