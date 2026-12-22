'use client';

/**
 * Branch + department filter bar for the payroll run page, plus its account-group
 * dropdown. (The report tabs have their own toolbar — report-toolbar.tsx.)
 * URL-driven, no local state — same rationale as employees/employee-filters.tsx
 * (shareable / bookmarkable / server re-renders straight from searchParams).
 *
 * The active month is preserved across every navigation, so picking a branch
 * never resets it. Dropdowns auto-submit on change; "ล้างตัวกรอง" clears every
 * filter while keeping the month.
 */

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useRef } from 'react';
import { SearchSelect } from '@/components/ui/search-select';

type Option = { id: string; name: string };

type Props = {
  /** Active period — preserved on every filter navigation. */
  period: { m?: string; from?: string; to?: string };
  branchId: string;
  departmentId: string;
  branches: readonly Option[];
  departments: readonly Option[];
  /** Active accounting-group id. Only meaningful with `accountingGroups`. */
  accountingGroupId?: string;
  /** Omit to hide the group dropdown. */
  accountingGroups?: readonly Option[];
};

export function ReportFilters({
  period,
  branchId,
  departmentId,
  branches,
  departments,
  accountingGroupId = '',
  accountingGroups,
}: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);

  /** Period params that ride along on every navigation. */
  function periodParams(): URLSearchParams {
    const p = new URLSearchParams();
    if (period.m) p.set('m', period.m);
    if (period.from) p.set('from', period.from);
    if (period.to) p.set('to', period.to);
    return p;
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const params = periodParams();
    for (const [k, v] of fd.entries()) {
      const value = typeof v === 'string' ? v.trim() : '';
      if (value) params.set(k, value);
    }
    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  const clearHref = (() => {
    const qs = periodParams().toString();
    return qs ? `${pathname}?${qs}` : pathname;
  })();

  const hasFilter = branchId !== '' || departmentId !== '' || accountingGroupId !== '';

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
      <FilterSelect
        name="branchId"
        defaultValue={branchId}
        ariaLabel="กรองตามสาขา"
        onChange={() => formRef.current?.requestSubmit()}
        options={[{ id: '', name: 'สาขาทั้งหมด' }, ...branches]}
      />
      <FilterSelect
        name="departmentId"
        defaultValue={departmentId}
        ariaLabel="กรองตามแผนก"
        onChange={() => formRef.current?.requestSubmit()}
        options={[{ id: '', name: 'แผนกทั้งหมด' }, ...departments]}
      />
      {accountingGroups && (
        <FilterSelect
          name="accountingGroupId"
          defaultValue={accountingGroupId}
          ariaLabel="กรองตามกลุ่มบัญชี"
          onChange={() => formRef.current?.requestSubmit()}
          options={[{ id: '', name: 'กลุ่มบัญชีทั้งหมด' }, ...accountingGroups]}
        />
      )}
      {hasFilter && (
        <Link
          href={clearHref}
          className="px-1 text-sm font-medium text-primary-700 hover:text-primary-800"
        >
          ✕ ล้างตัวกรอง
        </Link>
      )}
    </form>
  );
}

function FilterSelect({
  name,
  defaultValue,
  ariaLabel,
  onChange,
  options,
}: {
  name: string;
  defaultValue: string;
  ariaLabel: string;
  onChange: () => void;
  options: readonly Option[];
}) {
  return (
    <SearchSelect
      name={name}
      aria-label={ariaLabel}
      defaultValue={defaultValue}
      onChange={onChange}
      className="w-44"
    >
      {options.map((opt) => (
        <option key={opt.id || 'all'} value={opt.id}>
          {opt.name}
        </option>
      ))}
    </SearchSelect>
  );
}
