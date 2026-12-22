import Decimal from 'decimal.js';
import { minutesOf } from '@/lib/leave/units';

export type OtRateType = 'PerHourAmount' | 'Multiplier' | 'Legal';

/** Hours in a day's wage for OT: ÷30 ÷8, the law's basis and the customer's own
 *  table. Fixed rather than read from the leave settings, so editing the leave
 *  half-days can never re-price OT. */
export const LEGAL_DAY_HOURS = 8;

export type SalaryType = 'Monthly' | 'Daily' | 'Hourly';

/** Derive an hourly wage from an employee's salary. Monthly uses the Thai
 *  convention: ÷ workingDaysPerMonth ÷ standardDayHours. */
export function hourlyWage(args: {
  salaryType: SalaryType;
  baseSalary: Decimal | string | number;
  standardDayHours: number;
  workingDaysPerMonth: number;
}): Decimal {
  const base = new Decimal(args.baseSalary);
  switch (args.salaryType) {
    case 'Hourly':
      return base;
    case 'Daily':
      return base.div(args.standardDayHours);
    case 'Monthly':
      return base.div(args.workingDaysPerMonth).div(args.standardDayHours);
  }
}

/** OT pay for one entry. PerHourAmount = hours × ratePerHour; Multiplier =
 *  hours × wage × multiplier. Missing rate value → 0. Rounded to 2 dp. */
export function computeOtAmount(args: {
  minutes: number;
  rateType: Exclude<OtRateType, 'Legal'>;
  ratePerHour?: Decimal | string | number | null;
  multiplier?: Decimal | string | number | null;
  wage: Decimal;
}): Decimal {
  const hours = new Decimal(args.minutes).div(60);
  if (args.rateType === 'PerHourAmount') {
    return hours.times(new Decimal(args.ratePerHour ?? 0)).toDecimalPlaces(2);
  }
  return hours
    .times(args.wage)
    .times(new Decimal(args.multiplier ?? 0))
    .toDecimalPlaces(2);
}

/** Minutes a clock-out ran past the scheduled end ("HH:MM" both), clamped ≥0. */
export function overtimeMinutes(scheduledEnd: string, clockOut: string): number {
  const diff = minutesOf(clockOut) - minutesOf(scheduledEnd);
  return diff > 0 ? diff : 0;
}

type Num = Decimal | string | number;

export type LegalOtRates = {
  /** PayrollConfig.otMultiplier (×1.5). */
  workdayOt: Num;
  /** PayrollConfig.otHolidayWorkMultiplier (×1). */
  holidayWork: Num;
  /** PayrollConfig.otHolidayOtMultiplier (×3). */
  holidayOt: Num;
};

/** OT pay at the legal rates. On a holiday, `holidayWorkMinutes` of `minutes`
 *  were inside normal hours (×1, on top of the salary); the rest is ×3. */
export function computeLegalOtAmount(args: {
  minutes: number;
  isHoliday: boolean;
  holidayWorkMinutes: number;
  wage: Decimal;
  rates: LegalOtRates;
}): Decimal {
  const pay = (minutes: number, rate: Num) =>
    new Decimal(minutes).div(60).times(args.wage).times(rate);
  if (!args.isHoliday) return pay(args.minutes, args.rates.workdayOt).toDecimalPlaces(2);
  const work = Math.min(args.holidayWorkMinutes, args.minutes);
  return pay(work, args.rates.holidayWork)
    .plus(pay(args.minutes - work, args.rates.holidayOt))
    .toDecimalPlaces(2);
}

export type NormalDay = { start: string; end: string; breakStart: string; breakEnd: string };

/** Split a day-off shift ("HH:MM") into minutes inside normal hours (lunch
 *  excluded) and minutes outside them. */
export function splitHolidayMinutes(
  clockIn: string,
  clockOut: string,
  day: NormalDay,
): { work: number; ot: number } {
  const from = minutesOf(clockIn);
  const to = minutesOf(clockOut);
  if (to <= from) return { work: 0, ot: 0 };
  const overlap = (a: string, b: string) =>
    Math.max(0, Math.min(to, minutesOf(b)) - Math.max(from, minutesOf(a)));
  const inside = overlap(day.start, day.end);
  return { work: inside - overlap(day.breakStart, day.breakEnd), ot: to - from - inside };
}
