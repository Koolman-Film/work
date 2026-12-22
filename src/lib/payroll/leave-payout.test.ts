import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/leave/balance', () => ({}));
vi.mock('@/lib/leave/leave-config', () => ({}));

import { payoutYearOf, priceLeavePayout } from './leave-payout';

const price = (remaining: number | null | undefined, baseSalary = 12_000) =>
  priceLeavePayout({
    remaining,
    employee: { salaryType: 'Monthly', baseSalary },
    workingDaysPerMonth: 30,
    standardDayMinutes: 480,
  });

describe('unused leave payout', () => {
  it('pays only in December, for that same year', () => {
    expect(payoutYearOf('2026-12')).toBe(2026);
    expect(payoutYearOf('2026-11')).toBeNull();
    expect(payoutYearOf('2027-01')).toBeNull();
  });

  it('pays salary ÷ 30 per day, part days included', () => {
    expect(price(3 * 480)?.amount.toString()).toBe('1200');
    const part = price(2 * 480 + 240);
    expect(part?.amount.toString()).toBe('1000');
    expect(part?.days).toBe(2.5);
  });

  it('rounds the money once, at the end', () => {
    // 10000 ÷ 30 = 333.333…; three days are 1000, not 999.99.
    expect(price(3 * 480, 10_000)?.amount.toString()).toBe('1000');
  });

  it.each([null, undefined, 0, -480])('pays nothing for a balance of %s', (remaining) => {
    expect(price(remaining)).toBeNull();
  });
});
