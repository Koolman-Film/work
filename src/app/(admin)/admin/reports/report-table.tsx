'use client';

/**
 * The people list under each report. Shows only people with something to
 * report, highest first; the rest are one press away. A name search looks
 * through everyone, so a person with nothing still turns up.
 */

import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react';
import { Fragment, type ReactNode, useState } from 'react';
import { Avatar } from '@/components/ui/avatar';
import { ScrollArea } from '@/components/ui/scroll-area';
import { matchesName } from '@/lib/reports/report-view';
import { cn } from '@/lib/utils';
import type { PersonView } from './_load-people';

const FIRST = 10;

export type ReportColumn<T> = {
  key: string;
  label: string;
  /** Sort value, highest first. */
  value: (row: T) => number;
  cell: (row: T) => ReactNode;
  /** Keep on phones. Anything hidden must also be in the row's detail. */
  phone?: boolean;
};

type Sort = { key: string; asc: boolean };

export function ReportTable<T extends { person: PersonView }>({
  title,
  rows,
  columns,
  isActive,
  narrowed,
  q,
  restLabel,
  emptyLabel,
  detail,
}: {
  title: string;
  rows: readonly T[];
  /** The first column is the default sort. */
  columns: readonly ReportColumn<T>[];
  isActive: (row: T) => boolean;
  /** The chart has narrowed the list — never offer the inactive people then. */
  narrowed: boolean;
  q: string;
  restLabel: (n: number) => string;
  emptyLabel: string;
  detail: (row: T) => ReactNode;
}) {
  const [sort, setSort] = useState<Sort | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const [showRest, setShowRest] = useState(false);

  // A column can disappear (day filter); fall back to the default sort.
  const by: Sort =
    sort && (sort.key === 'name' || columns.some((c) => c.key === sort.key))
      ? sort
      : { key: columns[0]?.key ?? 'name', asc: false };
  const column = columns.find((c) => c.key === by.key);
  const order = (a: T, b: T) => {
    const byName = a.person.name.localeCompare(b.person.name, 'th');
    if (!column) return by.asc ? byName : -byName;
    const d = column.value(a) - column.value(b);
    return (by.asc ? d : -d) || byName;
  };

  const found = rows.filter((r) => matchesName(r.person, q));
  const active = found.filter(isActive).sort(order);
  const rest = narrowed ? [] : found.filter((r) => !isActive(r)).sort(order);
  const searching = q.trim() !== '';
  const visible = [
    ...(showAll || searching ? active : active.slice(0, FIRST)),
    ...(showRest || searching ? rest : []),
  ];
  const hidden = searching ? 0 : active.length - Math.min(active.length, FIRST);

  const press = (key: string) => setSort({ key, asc: by.key === key ? !by.asc : key === 'name' });
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const lastOnPhone = columns.filter((c) => c.phone).at(-1)?.key;

  const header = (key: string, label: string, right: boolean) => {
    const on = by.key === key;
    const Arrow = by.asc ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        onClick={() => press(key)}
        className={cn(
          'inline-flex items-center gap-1 rounded py-1 whitespace-nowrap hover:text-ink-1 focus-visible:outline-2 focus-visible:outline-primary-500',
          right && 'justify-end',
          on && 'font-semibold text-ink-1',
        )}
      >
        {label}
        {on && <Arrow size={13} aria-hidden="true" />}
      </button>
    );
  };
  const ariaSort = (key: string) =>
    by.key === key ? (by.asc ? 'ascending' : 'descending') : undefined;
  const link =
    'text-sm font-semibold text-primary-700 hover:text-primary-800 focus-visible:outline-2 focus-visible:outline-primary-500';

  return (
    <section className="overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 pt-4 pb-2">
        <h2 className="text-sm font-semibold text-ink-1">{title}</h2>
        {visible.length > 0 && <span className="text-[13px] text-ink-3">กดที่ชื่อเพื่อดูรายละเอียด</span>}
      </div>
      {visible.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-ink-3">
          {searching ? `ไม่พบชื่อ “${q.trim()}”` : emptyLabel}
        </p>
      ) : (
        <ScrollArea>
          <table className="w-full text-sm">
            <thead className="border-b border-line text-[13px] text-ink-3">
              <tr>
                <th
                  scope="col"
                  aria-sort={ariaSort('name')}
                  className="px-4 py-1.5 text-left font-medium"
                >
                  {header('name', 'พนักงาน', false)}
                </th>
                {columns.map((c) => (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={ariaSort(c.key)}
                    className={cn(
                      'px-2 py-1.5 text-right font-medium sm:px-4',
                      c.key === lastOnPhone && 'max-md:pr-4',
                      !c.phone && 'hidden md:table-cell',
                    )}
                  >
                    {header(c.key, c.label, true)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {visible.map((r) => {
                const { person: p } = r;
                const isOpen = open.has(p.id);
                const Chevron = isOpen ? ChevronDown : ChevronRight;
                return (
                  <Fragment key={p.id}>
                    <tr
                      onClick={() => toggle(p.id)}
                      className="cursor-pointer hover:bg-surface-hover"
                    >
                      <td className="py-2.5 pr-2 pl-4">
                        <div className="flex items-center gap-3">
                          {/* biome-ignore lint/a11y/noStaticElementInteractions: only keeps a press on the photo (which zooms) from also opening the row. */}
                          {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above. */}
                          <span className="flex shrink-0" onClick={(e) => e.stopPropagation()}>
                            <Avatar name={p.name} src={p.photoUrl} className="size-11 text-sm" />
                          </span>
                          <div className="min-w-0">
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggle(p.id);
                              }}
                              className="flex items-center gap-1 rounded text-left font-semibold text-ink-1 focus-visible:outline-2 focus-visible:outline-primary-500"
                            >
                              {p.name}
                              <Chevron
                                size={15}
                                aria-hidden="true"
                                className="shrink-0 text-ink-4"
                              />
                            </button>
                            <p className="text-[13px] text-ink-3">
                              {p.branch}
                              {p.department && (
                                <span className="hidden sm:inline"> · {p.department}</span>
                              )}
                            </p>
                          </div>
                        </div>
                      </td>
                      {columns.map((c) => (
                        <td
                          key={c.key}
                          className={cn(
                            'px-2 py-2.5 text-right text-ink-1 tabular whitespace-nowrap sm:px-4',
                            c.key === lastOnPhone && 'max-md:pr-4',
                            !c.phone && 'hidden md:table-cell',
                          )}
                        >
                          {c.cell(r)}
                        </td>
                      ))}
                    </tr>
                    {isOpen && (
                      <tr className="bg-surface-muted">
                        <td
                          colSpan={columns.length + 1}
                          className="px-4 pt-1 pb-4 whitespace-normal sm:pl-[4.75rem]"
                        >
                          {p.nickname?.trim() && (
                            <p className="py-1.5 text-[13px] text-ink-3">
                              {p.firstName} {p.lastName}
                              {p.department && <span className="sm:hidden"> · {p.department}</span>}
                            </p>
                          )}
                          {detail(r)}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </ScrollArea>
      )}
      {hidden > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 text-sm text-ink-3">
          <span>
            แสดง {showAll ? active.length : FIRST} จาก {active.length} คน
          </span>
          <button type="button" className={link} onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'ย่อรายการ' : `ดูอีก ${hidden} คน`}
          </button>
        </div>
      )}
      {!searching && rest.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 text-sm text-ink-3">
          <span>{restLabel(rest.length)}</span>
          <button type="button" className={link} onClick={() => setShowRest((v) => !v)}>
            {showRest ? 'ซ่อน' : 'แสดงทุกคน'}
          </button>
        </div>
      )}
    </section>
  );
}

/** The answer first: one sentence, then a quiet line of context. */
export function ReportLead({ children, sub }: { children: ReactNode; sub: ReactNode }) {
  return (
    <div className="mb-5">
      <p className="font-display text-xl leading-snug font-semibold text-balance text-ink-1">
        {children}
      </p>
      {sub && <p className="mt-1 text-sm text-ink-3">{sub}</p>}
    </div>
  );
}

/** Number with a thin bar, so big and small are visible without reading. */
export function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <span className="flex items-center justify-end gap-3">
      <span className="hidden w-28 md:block" aria-hidden="true">
        {value > 0 && (
          <span
            className="block h-2 rounded-r bg-primary-500"
            style={{ width: `${Math.max(3, (value / Math.max(1, max)) * 100)}%` }}
          />
        )}
      </span>
      <span className={cn('sm:min-w-16', value === 0 && 'text-ink-4')}>{value ? label : '–'}</span>
    </span>
  );
}

export function Chips({ children }: { children: ReactNode }) {
  return <ul className="flex flex-wrap gap-1.5">{children}</ul>;
}

export function Chip({ children }: { children: ReactNode }) {
  return (
    <li className="rounded-lg border border-line bg-surface px-2.5 py-1 text-[13px] text-ink-2">
      {children}
    </li>
  );
}
