'use client';

/**
 * One row of controls shared by the three reports: month, branch, department,
 * name search and download. Period / branch / department live in the URL and
 * reload the report; the name search only narrows the list on screen, so it
 * updates the URL in place (shareable, and the download picks it up) without a
 * server round-trip.
 */

import { ChevronDown, ChevronLeft, ChevronRight, Download, Search } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarMonth } from '@/components/ui/calendar-month';
import { SearchSelect } from '@/components/ui/search-select';
import { FLOATING_PANEL_CLASS, useFloatingPanel } from '@/components/ui/use-floating-panel';
import { clampRange, shiftMonth0 } from '@/lib/date/be-calendar';
import { adjacentMonths } from '@/lib/reports/period';
import { rangeLabelTh, shortMonthTh } from '@/lib/reports/report-view';
import { cn } from '@/lib/utils';

type Option = { id: string; name: string };

const CONTROL =
  'h-10 rounded-lg border border-line-strong bg-surface text-sm text-ink-1 focus-visible:border-primary-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/30';

const FORMATS = [
  { format: 'xlsx', label: 'Excel', hint: 'แก้ไขหรือคำนวณต่อ' },
  { format: 'pdf', label: 'PDF', hint: 'พิมพ์หรือส่งต่อ' },
  { format: 'csv', label: 'CSV', hint: 'นำเข้าโปรแกรมอื่น' },
];

export function ReportToolbar({
  report,
  period,
  branches,
  departments,
}: {
  report: 'attendance' | 'leave' | 'advance';
  period: { from: string; to: string; month: string | null };
  branches: readonly Option[];
  departments: readonly Option[];
}) {
  const pathname = usePathname();
  const router = useRouter();
  const search = useSearchParams();

  const hrefWith = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(search.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    const qs = p.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };

  const [q, setQ] = useState(search.get('q') ?? '');
  useEffect(() => {
    const onBack = () => setQ(new URLSearchParams(window.location.search).get('q') ?? '');
    window.addEventListener('popstate', onBack);
    return () => window.removeEventListener('popstate', onBack);
  }, []);
  function searchFor(value: string) {
    setQ(value);
    window.history.replaceState(null, '', hrefWith({ q: value.trim() || null }));
  }

  const branchId = search.get('branchId') ?? '';
  const departmentId = search.get('departmentId') ?? '';

  return (
    <div className="mb-6 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
      <PeriodControl period={period} hrefWith={hrefWith} />
      <SearchSelect
        aria-label="กรองตามสาขา"
        value={branchId}
        onChange={(e) => router.push(hrefWith({ branchId: e.target.value }))}
        className="sm:w-36 [&>button]:min-h-10 [&>button]:rounded-lg"
      >
        <option value="">ทุกสาขา</option>
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </SearchSelect>
      <SearchSelect
        aria-label="กรองตามแผนก"
        value={departmentId}
        onChange={(e) => router.push(hrefWith({ departmentId: e.target.value }))}
        className="sm:w-36 [&>button]:min-h-10 [&>button]:rounded-lg"
      >
        <option value="">ทุกแผนก</option>
        {departments.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}
          </option>
        ))}
      </SearchSelect>
      <div className="relative sm:min-w-56 sm:flex-1">
        <Search
          size={16}
          aria-hidden="true"
          className="pointer-events-none absolute top-3 left-3 text-ink-4"
        />
        <input
          type="search"
          value={q}
          onChange={(e) => searchFor(e.target.value)}
          placeholder="ค้นหาชื่อ"
          aria-label="ค้นหาชื่อพนักงาน"
          className={cn(CONTROL, 'w-full pr-3 pl-9 placeholder:text-ink-4')}
        />
      </div>
      <DownloadMenu report={report} search={search.toString()} q={q.trim()} />
      {(branchId || departmentId || q) && (
        <Link
          href={hrefWith({ branchId: null, departmentId: null, q: null })}
          onClick={() => setQ('')}
          className="col-span-2 px-1 text-sm font-medium text-primary-700 hover:text-primary-800"
        >
          ล้างตัวกรอง
        </Link>
      )}
    </div>
  );
}

function PeriodControl({
  period,
  hrefWith,
}: {
  period: { from: string; to: string; month: string | null };
  hrefWith: (next: Record<string, string | null>) => string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [view, setView] = useState({ year: 0, month0: 0 });
  const anchorRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useFloatingPanel(open, close, anchorRef, panelRef);

  const { prev, next } = adjacentMonths(period.month ?? period.to.slice(0, 7));
  const month = (m: string) => hrefWith({ m, from: null, to: null });
  const range = rangeLabelTh(period.from, period.to);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  const arrow =
    'grid h-full w-9 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-surface-hover hover:text-ink-1 focus-visible:outline-2 focus-visible:outline-primary-500';

  function toggle() {
    const show = period.month ?? period.from;
    setView({ year: Number(show.slice(0, 4)), month0: Number(show.slice(5, 7)) - 1 });
    setStart(null);
    setHover(null);
    setOpen((o) => !o);
  }

  function pick(iso: string) {
    if (!start) {
      setStart(iso);
      return;
    }
    const r = clampRange(start, iso);
    setOpen(false);
    router.push(hrefWith({ from: r.from, to: r.to, m: null }));
  }

  return (
    <div
      ref={anchorRef}
      tabIndex={-1}
      className={cn(CONTROL, 'col-span-2 flex items-center justify-between sm:w-auto')}
    >
      <Link href={month(prev)} aria-label="เดือนก่อนหน้า" className={arrow}>
        <ChevronLeft size={18} />
      </Link>
      <button
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="เลือกช่วงวันที่เอง"
        className="flex h-full items-center gap-2 rounded-lg px-2 whitespace-nowrap hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-primary-500"
      >
        <span className="font-semibold">
          {period.month ? shortMonthTh(period.month) : 'กำหนดเอง'}
        </span>
        <span className="text-[13px] text-ink-3">{range}</span>
        <ChevronDown size={15} aria-hidden="true" className="text-ink-4" />
      </button>
      <Link href={month(next)} aria-label="เดือนถัดไป" className={arrow}>
        <ChevronRight size={18} />
      </Link>

      {open && (
        <div
          ref={panelRef}
          popover="manual"
          role="dialog"
          aria-label="เลือกช่วงวันที่"
          className={cn(FLOATING_PANEL_CLASS, 'p-3')}
        >
          <p className="mb-2 text-sm text-ink-2" aria-live="polite">
            {start ? 'เลือกวันสุดท้าย' : 'เลือกวันแรกของช่วงที่ต้องการดู'}
          </p>
          {/* The panel is already a card; drop the calendar's own frame. */}
          <div className="[&>div]:w-full [&>div]:border-0 [&>div]:p-0 [&>div]:shadow-none">
            <CalendarMonth
              viewYear={view.year}
              viewMonth0={view.month0}
              rangeFrom={start ?? period.from}
              rangeTo={start ? hover : period.to}
              hover={hover}
              onHover={setHover}
              today={today}
              onPick={pick}
              onNavMonth={(delta) => setView((v) => shiftMonth0(v.year, v.month0, delta))}
            />
          </div>
          <Link
            href={hrefWith({ m: null, from: null, to: null })}
            onClick={close}
            className="mt-2 inline-block text-sm font-medium text-primary-700 hover:text-primary-800"
          >
            กลับไปเดือนปัจจุบัน
          </Link>
        </div>
      )}
    </div>
  );
}

function DownloadMenu({ report, search, q }: { report: string; search: string; q: string }) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useFloatingPanel(open, close, anchorRef, panelRef);

  const href = (format: string) => {
    const p = new URLSearchParams(search);
    p.set('format', format);
    return `/admin/reports/${report}/export?${p.toString()}`;
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={cn(
          CONTROL,
          'inline-flex items-center justify-center gap-2 px-3 font-medium hover:bg-surface-hover',
        )}
      >
        <Download size={16} aria-hidden="true" />
        ดาวน์โหลด
        <ChevronDown size={15} aria-hidden="true" className="text-ink-4" />
      </button>
      {open && (
        <div ref={panelRef} popover="manual" className={FLOATING_PANEL_CLASS}>
          {FORMATS.map((f) => (
            <a
              key={f.format}
              href={href(f.format)}
              download
              onClick={close}
              className="block rounded-md px-2.5 py-2 text-sm hover:bg-primary-50 focus-visible:bg-primary-50 focus-visible:outline-none"
            >
              <span className="font-medium text-ink-1">{f.label}</span>
              <span className="block text-[13px] text-ink-3">{f.hint}</span>
            </a>
          ))}
          <p className="mt-1 border-t border-line px-2.5 pt-2 pb-1 text-xs text-ink-3">
            {q ? `เฉพาะชื่อที่ค้นหา “${q}”` : 'มีรายชื่อครบทุกคนตามตัวกรองที่เลือก'}
          </p>
        </div>
      )}
    </>
  );
}
