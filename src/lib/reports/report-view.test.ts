import { describe, expect, it } from 'vitest';
import {
  chartBuckets,
  dayLabelTh,
  matchesName,
  peoplePerBucket,
  rangeLabelTh,
  shortMonthTh,
} from './report-view';

describe('Thai labels', () => {
  it('names the weekday, day and month', () => {
    expect(dayLabelTh('2026-12-04')).toBe('ศ. 4 ธ.ค.');
    expect(shortMonthTh('2026-12')).toBe('ธ.ค. 2569');
  });
  it('adds years only when the range crosses New Year', () => {
    expect(rangeLabelTh('2026-11-26', '2026-12-25')).toBe('26 พ.ย. – 25 ธ.ค.');
    expect(rangeLabelTh('2026-12-26', '2027-01-25')).toBe('26 ธ.ค. 2569 – 25 ม.ค. 2570');
    expect(rangeLabelTh('2026-12-04', '2026-12-04')).toBe('4 ธ.ค.');
  });
});

describe('chartBuckets', () => {
  it('draws one bar per day for a payroll month', () => {
    const { step, buckets } = chartBuckets('2026-11-26', '2026-12-25');
    expect(step).toBe('day');
    expect(buckets).toHaveLength(30);
    expect(buckets[0]?.tick).toBe('26 พ.ย.');
    expect(buckets[1]?.tick).toBe('');
    expect(buckets[21]?.tick).toBe('17 ธ.ค.');
    expect(buckets[28]?.tick).toBe(''); // would run past the edge
  });
  it.each([
    ['2026-10-01', '2026-12-25', 'week'],
    ['2026-01-15', '2026-12-25', 'month'],
  ])('covers %s–%s with no gap or overlap, per %s', (from, to, expected) => {
    const { step, buckets } = chartBuckets(from, to);
    expect(step).toBe(expected);
    expect(buckets[0]?.from).toBe(from);
    expect(buckets.at(-1)?.to).toBe(to);
    for (let i = 1; i < buckets.length; i++) {
      const gap = Date.parse(buckets[i]!.from) - Date.parse(buckets[i - 1]!.to);
      expect(gap).toBe(86_400_000);
    }
  });
});

describe('peoplePerBucket', () => {
  it('counts a person once per bar', () => {
    const { buckets } = chartBuckets('2026-12-01', '2026-12-02');
    const items = [
      { employeeId: 'a', date: '2026-12-01' },
      { employeeId: 'a', date: '2026-12-01' },
      { employeeId: 'b', date: '2026-12-01' },
      { employeeId: 'b', date: '2026-12-03' },
    ];
    expect(peoplePerBucket(buckets, items)).toEqual([2, 0]);
  });
});

describe('matchesName', () => {
  const p = { firstName: 'Somchai', lastName: 'Jaidee', nickname: 'ชาย' };
  it('matches any one name, ignoring case and outer spaces', () => {
    expect(matchesName(p, ' som ')).toBe(true);
    expect(matchesName(p, 'JAI')).toBe(true);
    expect(matchesName(p, 'ชา')).toBe(true);
    expect(matchesName(p, '')).toBe(true);
    expect(matchesName(p, 'Somchai Jaidee')).toBe(false); // as the server filter does
    expect(matchesName({ ...p, nickname: null }, 'ชา')).toBe(false);
  });
});
