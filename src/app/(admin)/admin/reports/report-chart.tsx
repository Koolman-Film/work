'use client';

import Link from 'next/link';
import { type ChartBucket, type ChartStep, inBucket } from '@/lib/reports/report-view';
import { cn } from '@/lib/utils';

const STEP_TH: Record<ChartStep, string> = { day: 'วัน', week: 'สัปดาห์', month: 'เดือน' };

/** People per day (or week / month on long ranges). Each bar is a button that
 *  narrows the list below to that bar. */
export function PeopleChart({
  title,
  step,
  buckets,
  counts,
  selected,
  onSelect,
}: {
  /** e.g. "จำนวนคนมาสาย" — the step is appended. */
  title: string;
  step: ChartStep;
  buckets: readonly ChartBucket[];
  counts: readonly number[];
  selected: ChartBucket | null;
  onSelect: (b: ChartBucket | null) => void;
}) {
  const max = Math.max(1, ...counts);
  return (
    <section className="mb-6 rounded-xl border border-line bg-surface p-4 sm:p-5">
      <div className="mb-3 flex min-h-6 flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="text-sm font-semibold text-ink-1">
          {title}ต่อ{STEP_TH[step]}
        </h2>
        {selected ? (
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="text-sm font-medium text-primary-700 hover:text-primary-800"
          >
            ดูทั้งช่วง
          </button>
        ) : (
          <span className="text-[13px] text-ink-3">กดที่แท่งเพื่อดูว่ามีใครบ้าง</span>
        )}
      </div>
      <div className="flex h-28 items-stretch gap-px border-b border-line-strong sm:gap-0.5">
        {buckets.map((b, i) => {
          const n = counts[i] ?? 0;
          const on = selected != null && inBucket(b, selected.from);
          const label = `${b.label}: ${n} คน`;
          return (
            <button
              key={b.from}
              type="button"
              disabled={n === 0}
              aria-pressed={on}
              aria-label={label}
              title={label}
              onClick={() => onSelect(on ? null : b)}
              className={cn(
                'flex min-w-0 flex-1 flex-col items-center justify-end rounded-t enabled:hover:bg-primary-50 focus-visible:outline-2 focus-visible:outline-primary-500',
                on && 'bg-primary-100',
              )}
            >
              {n > 0 && (
                <>
                  <span
                    className={cn(
                      'text-[11px] leading-4 tabular sm:text-xs',
                      on ? 'font-semibold text-primary-700' : 'text-ink-3',
                    )}
                  >
                    {n}
                  </span>
                  <span
                    className="block w-full max-w-6 rounded-t bg-primary-500"
                    style={{ height: `${Math.max(3, (n / max) * 88)}px` }}
                  />
                </>
              )}
            </button>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-px text-xs text-ink-3 sm:gap-0.5" aria-hidden="true">
        {buckets.map((b) => (
          <span key={b.from} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">
            {b.tick}
          </span>
        ))}
      </div>
    </section>
  );
}

/** Baht per branch, highest first; each row filters the report to that branch. */
export function BranchBars({
  title,
  rows,
  hrefFor,
}: {
  title: string;
  rows: readonly { id: string; name: string; value: number; label: string }[];
  hrefFor: (branchId: string) => string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <section className="mb-6 rounded-xl border border-line bg-surface p-4 sm:p-5">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="text-sm font-semibold text-ink-1">{title}</h2>
        <span className="text-[13px] text-ink-3">กดที่สาขาเพื่อดูเฉพาะสาขานั้น</span>
      </div>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <Link
              href={hrefFor(r.id)}
              className="-mx-2 grid grid-cols-[7rem_1fr_auto] items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-primary-50 focus-visible:outline-2 focus-visible:outline-primary-500 sm:grid-cols-[11rem_1fr_auto]"
            >
              <span className="truncate text-ink-2">{r.name}</span>
              <span
                className="h-3.5 rounded-r bg-primary-500"
                style={{ width: `${Math.max(1, (r.value / max) * 100)}%` }}
              />
              <span className="min-w-20 text-right font-semibold text-ink-1 tabular">
                {r.label}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
