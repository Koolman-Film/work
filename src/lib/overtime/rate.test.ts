import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  computeLegalOtAmount,
  computeOtAmount,
  hourlyWage,
  overtimeMinutes,
  splitHolidayMinutes,
} from './rate';

describe('hourlyWage', () => {
  it('Hourly → baseSalary as-is', () => {
    expect(
      hourlyWage({
        salaryType: 'Hourly',
        baseSalary: 60,
        standardDayHours: 7,
        workingDaysPerMonth: 30,
      }).toNumber(),
    ).toBe(60);
  });

  it('Daily → base / standardDayHours', () => {
    expect(
      hourlyWage({
        salaryType: 'Daily',
        baseSalary: 700,
        standardDayHours: 7,
        workingDaysPerMonth: 30,
      }).toNumber(),
    ).toBe(100);
  });

  it('Monthly → base / (workingDaysPerMonth × standardDayHours)', () => {
    expect(
      hourlyWage({
        salaryType: 'Monthly',
        baseSalary: 21000,
        standardDayHours: 7,
        workingDaysPerMonth: 30,
      }).toNumber(),
    ).toBe(100); // 21000 / 30 / 7
  });
});

describe('computeOtAmount', () => {
  const wage = new Decimal(100);

  it('PerHourAmount → hours × ratePerHour', () => {
    expect(
      computeOtAmount({
        minutes: 90,
        rateType: 'PerHourAmount',
        ratePerHour: 120,
        wage,
      }).toNumber(),
    ).toBe(180); // 1.5h × 120
  });

  it('Multiplier → hours × wage × multiplier', () => {
    expect(
      computeOtAmount({ minutes: 120, rateType: 'Multiplier', multiplier: 1.5, wage }).toNumber(),
    ).toBe(300); // 2h × 100 × 1.5
  });

  it('missing rate value → 0', () => {
    expect(computeOtAmount({ minutes: 60, rateType: 'PerHourAmount', wage }).toNumber()).toBe(0);
  });
});

describe('overtimeMinutes', () => {
  it('positive difference past scheduled end', () => {
    expect(overtimeMinutes('17:00', '18:30')).toBe(90);
  });

  it('clamps to 0 when not past end', () => {
    expect(overtimeMinutes('17:00', '16:45')).toBe(0);
    expect(overtimeMinutes('17:00', '17:00')).toBe(0);
  });
});

describe('computeLegalOtAmount — the board table (฿12,000 → ฿50/h)', () => {
  const rates = { workdayOt: '1.5', holidayWork: '1', holidayOt: '3' };
  const wage = new Decimal(50);
  const at = (minutes: number, isHoliday = false, holidayWorkMinutes = 0) =>
    computeLegalOtAmount({ minutes, isHoliday, holidayWorkMinutes, wage, rates }).toNumber();

  it('workday OT ×1.5 = ฿75/h', () => expect(at(60)).toBe(75));
  it('7.5 h of workday OT = ฿562.50', () => expect(at(450)).toBe(562.5));
  it('holiday work within normal hours ×1 = ฿50/h', () => expect(at(480, true, 480)).toBe(400));
  it('holiday OT ×3 = ฿150/h', () => expect(at(60, true, 0)).toBe(150));
  it('a holiday shift running over: 8 h ×1 + 2 h ×3', () => expect(at(600, true, 480)).toBe(700));
  it('ignores holiday minutes on a workday', () => expect(at(60, false, 60)).toBe(75));
});

describe('splitHolidayMinutes', () => {
  const day = { start: '09:00', end: '18:00', breakStart: '12:00', breakEnd: '13:00' };
  it('09:00–18:00 is 8 h of holiday work, lunch excluded', () =>
    expect(splitHolidayMinutes('09:00', '18:00', day)).toEqual({ work: 480, ot: 0 }));
  it('time past 18:00 is OT', () =>
    expect(splitHolidayMinutes('09:00', '20:00', day)).toEqual({ work: 480, ot: 120 }));
  it('time before 09:00 is OT', () =>
    expect(splitHolidayMinutes('08:00', '12:00', day)).toEqual({ work: 180, ot: 60 }));
  it('an evening-only call-in is all OT', () =>
    expect(splitHolidayMinutes('19:00', '21:00', day)).toEqual({ work: 0, ot: 120 }));
  it('starting during lunch does not go negative', () =>
    expect(splitHolidayMinutes('12:30', '15:00', day)).toEqual({ work: 120, ot: 0 }));
  it('a clock-out before the clock-in counts nothing', () =>
    expect(splitHolidayMinutes('18:00', '09:00', day)).toEqual({ work: 0, ot: 0 }));
});
