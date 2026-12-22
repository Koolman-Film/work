import { describe, expect, it } from 'vitest';
import { bangkokHourOf, checkInButtons } from './check-in-buttons';

const at = (bangkokHour: number, hasCheckedIn: boolean, hasCheckedOut = false) =>
  checkInButtons({ bangkokHour, hasCheckedIn, hasCheckedOut });

describe('checkInButtons', () => {
  it('leads with check-in until checked in, whatever the hour', () => {
    expect(at(8, false)).toEqual({ checkIn: 'big', checkOut: 'locked' });
    expect(at(14, false)).toEqual({ checkIn: 'big', checkOut: 'locked' });
  });
  it('keeps a morning check-out small', () => {
    expect(at(9, true)).toEqual({ checkIn: 'done', checkOut: 'small' });
    expect(at(11, true).checkOut).toBe('small');
  });
  it('leads with check-out from midday', () => {
    expect(at(12, true).checkOut).toBe('big');
    expect(at(18, true).checkOut).toBe('big');
  });
  it('is finished once checked out', () => {
    expect(at(18, true, true)).toEqual({ checkIn: 'done', checkOut: 'done' });
  });
});

describe('bangkokHourOf', () => {
  it('reads the hour in Bangkok, across the UTC date line', () => {
    expect(bangkokHourOf(new Date('2026-12-22T05:00:00Z'))).toBe(12);
    expect(bangkokHourOf(new Date('2026-12-22T18:30:00Z'))).toBe(1);
  });
});
