import { describe, expect, it } from 'vitest';
import { earliestStartYmd, isShortNotice } from './notice';

describe('leave notice', () => {
  it('has no rule when unset', () => {
    expect(earliestStartYmd('2026-12-22', null)).toBeNull();
    expect(isShortNotice('2026-12-15', '2026-12-22', null)).toBe(false);
  });
  it.each([
    ['2026-12-22', 1, true], // the same morning
    ['2026-12-23', 1, false],
    ['2026-12-24', 3, true],
    ['2026-12-25', 3, false],
    ['2026-12-21', 1, true], // back-dated
  ])('start %s with %i days notice → too soon: %s', (start, days, tooSoon) =>
    expect(isShortNotice(start, '2026-12-22', days)).toBe(tooSoon));
  it('counts across the year end', () => {
    expect(earliestStartYmd('2026-12-30', 3)).toBe('2027-01-02');
  });
});
