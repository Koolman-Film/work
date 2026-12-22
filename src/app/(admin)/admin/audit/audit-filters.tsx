'use client';

/**
 * Audit log filter bar — URL-driven, no local state.
 *
 * Mirrors `employee-filters.tsx`'s pattern: the form strips empty fields
 * and pushes a minimal querystring, so the Server Component page re-renders
 * the log directly from searchParams.
 *
 * Unlike the employee filters, this bar does NOT auto-submit on change —
 * date inputs and the actor/action/entity dropdowns are commonly combined
 * before running a query, so a single explicit "กรอง" submit avoids firing
 * a fetch per keystroke/selection.
 *
 * Filter changes always reset keyset pagination: `cursor` is never read
 * from the form and is therefore dropped from the resulting URL.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { DateRangeField } from '@/components/ui/date-range-field';
import { SearchSelect } from '@/components/ui/search-select';
import { ACTION_LABELS, ENTITY_TYPE_LABELS } from '@/lib/audit/labels';

type AuditFiltersProps = {
  initial: {
    actor?: string;
    action?: string;
    entityType?: string;
    dateFrom?: string;
    dateTo?: string;
  };
  actors: { id: string; label: string }[];
};

export function AuditFilters({ initial, actors }: AuditFiltersProps) {
  const router = useRouter();

  // Strip empty fields from the URL before navigation, and never carry
  // `cursor` — filter changes reset keyset pagination.
  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const params = new URLSearchParams();
    for (const [k, v] of fd.entries()) {
      const value = typeof v === 'string' ? v.trim() : '';
      if (value) params.set(k, value);
    }
    const qs = params.toString();
    router.push(qs ? `/admin/audit?${qs}` : '/admin/audit');
  }

  const hasAnyFilter =
    !!initial.actor ||
    !!initial.action ||
    !!initial.entityType ||
    !!initial.dateFrom ||
    !!initial.dateTo;

  return (
    <form onSubmit={handleSubmit} className="mb-4 space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1 text-xs text-ink-3">
          <span>ผู้กระทำ</span>
          <SearchSelect
            aria-label="ผู้กระทำ"
            name="actor"
            defaultValue={initial.actor ?? ''}
            className="w-52"
          >
            <option value="">ทั้งหมด</option>
            {actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </SearchSelect>
        </div>

        <div className="flex flex-col gap-1 text-xs text-ink-3">
          <span>การกระทำ</span>
          <SearchSelect
            aria-label="การกระทำ"
            name="action"
            defaultValue={initial.action ?? ''}
            className="w-52"
          >
            <option value="">ทั้งหมด</option>
            {Object.entries(ACTION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </SearchSelect>
        </div>

        <div className="flex flex-col gap-1 text-xs text-ink-3">
          <span>ประเภทรายการ</span>
          <SearchSelect
            aria-label="ประเภทรายการ"
            name="entityType"
            defaultValue={initial.entityType ?? ''}
            className="w-52"
          >
            <option value="">ทั้งหมด</option>
            {Object.entries(ENTITY_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </SearchSelect>
        </div>

        <div className="flex flex-col gap-1 text-xs text-ink-3">
          <span>ช่วงวันที่</span>
          <DateRangeField
            fromName="dateFrom"
            toName="dateTo"
            defaultFrom={initial.dateFrom || undefined}
            defaultTo={initial.dateTo || undefined}
          />
        </div>

        <Button type="submit" variant="secondary" size="md">
          กรอง
        </Button>
      </div>

      {hasAnyFilter && (
        <div className="flex justify-end text-xs text-ink-3">
          <Link href="/admin/audit" className="font-medium text-primary-700 hover:text-primary-800">
            ✕ ล้างทั้งหมด
          </Link>
        </div>
      )}
    </form>
  );
}
