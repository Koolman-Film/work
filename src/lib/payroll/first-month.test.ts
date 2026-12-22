import { describe, expect, it } from 'vitest';
import { firstMonthDaysOff } from './first-month';

const from = '2027-01-01';

describe('firstMonthDaysOff', () => {
  it('counts the calendar days before the start date', () => {
    expect(firstMonthDaysOff({ hiredYmd: '2027-01-05', month: '2027-01', from })).toBe(4);
    expect(firstMonthDaysOff({ hiredYmd: '2027-01-19', month: '2027-01', from })).toBe(18);
  });

  it('is a full month when hired on the 1st', () => {
    expect(firstMonthDaysOff({ hiredYmd: '2027-01-01', month: '2027-01', from })).toBe(0);
  });

  it('is a full month for every later month', () => {
    expect(firstMonthDaysOff({ hiredYmd: '2027-01-19', month: '2027-02', from })).toBe(0);
  });

  it('covers the whole month when the person had not started yet', () => {
    expect(firstMonthDaysOff({ hiredYmd: '2027-02-03', month: '2027-01', from })).toBe(31);
  });

  it('is off when no start date is set', () => {
    expect(firstMonthDaysOff({ hiredYmd: '2027-01-19', month: '2027-01', from: null })).toBe(0);
  });

  it('leaves people hired before the switch-on date alone', () => {
    // Their first month was already reduced by hand.
    expect(firstMonthDaysOff({ hiredYmd: '2026-12-19', month: '2026-12', from })).toBe(0);
    expect(firstMonthDaysOff({ hiredYmd: '2026-12-19', month: '2026-11', from })).toBe(0);
  });
});
