/**
 * Pure helpers behind the /admin/reports/* screens: chart buckets, Thai day
 * labels and name matching. No server imports — the client views use these too.
 * Dates are YYYY-MM-DD strings (Bangkok calendar days).
 */

const MONTH_TH = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
] as const;
const WEEKDAY_TH = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'] as const;
const DAY_MS = 86_400_000;

const at = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);
const ymdOf = (d: Date) => d.toISOString().slice(0, 10);

/** "4 ธ.ค." */
export function dayMonthTh(ymd: string): string {
  return `${Number(ymd.slice(8, 10))} ${MONTH_TH[Number(ymd.slice(5, 7)) - 1]}`;
}

/** "ศ. 4 ธ.ค." */
export function dayLabelTh(ymd: string): string {
  return `${WEEKDAY_TH[at(ymd).getUTCDay()]} ${dayMonthTh(ymd)}`;
}

/** "26 พ.ย. – 25 ธ.ค.", with Buddhist years once the range crosses New Year. */
export function rangeLabelTh(from: string, to: string): string {
  if (from === to) return dayMonthTh(from);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const one = (d: string) =>
    sameYear ? dayMonthTh(d) : `${dayMonthTh(d)} ${Number(d.slice(0, 4)) + 543}`;
  return `${one(from)} – ${one(to)}`;
}

/** "ธ.ค. 2569" from "2026-12". */
export function shortMonthTh(ym: string): string {
  return `${MONTH_TH[Number(ym.slice(5, 7)) - 1]} ${Number(ym.slice(0, 4)) + 543}`;
}

export type ChartStep = 'day' | 'week' | 'month';
export type ChartBucket = {
  from: string;
  to: string;
  /** Full label for the tooltip and the filtered-list heading. */
  label: string;
  /** Shown under the axis; empty = no tick. */
  tick: string;
};

/**
 * Split a period into chart bars: one per day for a normal month, per week up
 * to about half a year, per calendar month beyond that — so a custom range of
 * any length still draws bars wide enough to read and press.
 */
export function chartBuckets(
  from: string,
  to: string,
): { step: ChartStep; buckets: ChartBucket[] } {
  const days = Math.round((at(to).getTime() - at(from).getTime()) / DAY_MS) + 1;
  const step: ChartStep = days <= 45 ? 'day' : days <= 190 ? 'week' : 'month';
  const buckets: ChartBucket[] = [];
  const last = step === 'day' ? days : Math.ceil(days / 7);
  let start = from;
  while (start <= to) {
    let end = start;
    if (step === 'week') end = ymdOf(new Date(at(start).getTime() + 6 * DAY_MS));
    if (step === 'month') {
      const d = at(start);
      end = ymdOf(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
    }
    if (end > to) end = to;
    const i = buckets.length;
    buckets.push({
      from: start,
      to: end,
      label: step === 'day' ? dayLabelTh(start) : rangeLabelTh(start, end),
      tick:
        step === 'day'
          ? // Not on the last few bars: the label would run past the chart's edge.
            i % 7 === 0 && last - i >= 4
            ? dayMonthTh(start)
            : ''
          : step === 'week'
            ? i % 4 === 0 && last - i >= 2
              ? dayMonthTh(start)
              : ''
            : (MONTH_TH[Number(start.slice(5, 7)) - 1] as string),
    });
    start = ymdOf(new Date(at(end).getTime() + DAY_MS));
  }
  return { step, buckets };
}

export function inBucket(b: Pick<ChartBucket, 'from' | 'to'>, date: string): boolean {
  return date >= b.from && date <= b.to;
}

/** Distinct people per bucket — a person counts once however many entries they have. */
export function peoplePerBucket(
  buckets: readonly ChartBucket[],
  items: readonly { employeeId: string; date: string }[],
): number[] {
  return buckets.map(
    (b) => new Set(items.filter((i) => inBucket(b, i.date)).map((i) => i.employeeId)).size,
  );
}

/** Same rule as the server's `q` filter (employeeWhere), so the screen and the
 *  downloaded file agree on who a search matches. */
export function matchesName(
  p: { firstName: string; lastName: string; nickname: string | null },
  q: string,
): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return [p.firstName, p.lastName, p.nickname ?? ''].some((s) => s.toLowerCase().includes(needle));
}
