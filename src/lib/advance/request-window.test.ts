import { describe, expect, it } from 'vitest';
import { advanceRequestWindow, isInsideRequestWindow } from './request-window';

describe('advanceRequestWindow', () => {
  it('is off until both days are set', () => {
    expect(advanceRequestWindow(null)).toBeNull();
    expect(advanceRequestWindow({ advanceFromDay: null, advanceToDay: null })).toBeNull();
    expect(advanceRequestWindow({ advanceFromDay: 5, advanceToDay: null })).toBeNull();
  });
  it('ignores a reversed pair rather than blocking everyone', () => {
    expect(advanceRequestWindow({ advanceFromDay: 26, advanceToDay: 5 })).toBeNull();
  });
});

describe('isInsideRequestWindow', () => {
  const w = { from: 5, to: 26 };
  it.each([
    ['2026-12-04', false],
    ['2026-12-05', true],
    ['2026-12-26', true],
    ['2026-12-27', false],
  ])('%s → %s', (day, open) => expect(isInsideRequestWindow(day, w)).toBe(open));
  it('is always open when off', () => expect(isInsideRequestWindow('2026-12-31', null)).toBe(true));
});
