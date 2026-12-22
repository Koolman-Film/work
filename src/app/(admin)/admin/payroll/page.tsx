import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { type Column, ResponsiveTable } from '@/components/ui/responsive-table';
import { StatCard } from '@/components/ui/stat-card';
import { StatusBadge, type StatusKey } from '@/components/ui/status-badge';
import { canDo } from '@/lib/auth/check-permission';
import { requireGlobalPermission } from '@/lib/auth/require-global-permission';
import { prisma } from '@/lib/db/prisma';
import { formatTHB, formatTHB2, monthLabelTh } from '@/lib/format';
import { loadCutoffRules } from '@/lib/payroll/cutoff-load';
import type { Cutoff } from '@/lib/payroll/cutoff-rule';
import { deductionBreakdown, deductionBreakdownLabel } from '@/lib/payroll/deduction-breakdown';
import { payrollPeriodLabel } from '@/lib/payroll/period';

/** Degrades to no label on a bad config instead of throwing on render. */
function safePeriodLabel(month: string, cutoff: Cutoff): string | null {
  try {
    return payrollPeriodLabel(month, cutoff);
  } catch {
    return null;
  }
}

import { WITHOUT_LEAVER_DRAFTS } from '@/lib/payroll/leaver-drafts';
import { INCOME_COMPONENTS } from '@/lib/payroll/reconcile';
import { previewPayrollDrafts } from '@/lib/payroll/run';
import {
  asUuid,
  loadAccountingGroupOptions,
  loadReportCutoff,
  loadReportFilterOptions,
} from '../reports/_load-filter-options';
import { ReportFilters } from '../reports/report-filters';
import {
  calculatePayrollAction,
  createRowAdjustment,
  deleteRowAdjustment,
  loadPayrollRowDetailAction,
  lockPayrollAction,
  publishOnePayrollAction,
  publishPayrollAction,
  resendPayslipNotificationAction,
} from './actions';
import { loadReasonSuggestions } from './adjustments/_reason-options';
import { RowAdjust, type RowAdjustment } from './row-adjust';
import { type FrozenSlipVM, RowDetail } from './row-detail';
import { RunActionForm } from './run-action-form';

/**
 * /admin/payroll — monthly payroll run (รันเงินเดือนรายเดือน).
 *
 * Flow: เลือกเดือน → คำนวณ (Draft) → ตรวจตาราง → เผยแพร่ (Published, ส่ง LINE)
 * → ล็อก (Locked). The table lists every Payroll row of the month with its
 * income/deduction buckets and a company-total summary strip (requirement:
 * "ยอดสรุป เงินสุทธิทั้งหมดในแต่ละเดือน").
 *
 * Buttons render only when the current admin holds the matching permission
 * (payroll.run / payroll.publish) — the Server Actions re-enforce anyway.
 */

type SearchParams = Promise<{
  m?: string;
  msg?: string;
  /** 'alert' → render `msg` with the amber/`role="alert"` treatment instead
   *  of the green success banner. Set by actions.ts for a partial publish or
   *  an outright failure — anything a skimming admin must not read as a
   *  clean, complete success (Defect 5). Any other value (including absent)
   *  renders the green banner, matching every pre-existing caller of `back()`
   *  that never set severity. */
  sev?: string;
  branchId?: string;
  departmentId?: string;
  accountingGroupId?: string;
}>;

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Current YYYY-MM in Bangkok. */
function currentMonth(): string {
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    timeZone: 'Asia/Bangkok',
  }).format(new Date());
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y as number, (m as number) - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

const STATUS_INFO: Record<string, { key: StatusKey; label: string }> = {
  Draft: { key: 'draft', label: 'ฉบับร่าง' },
  Published: { key: 'published', label: 'เผยแพร่แล้ว' },
  Locked: { key: 'locked', label: 'ล็อกแล้ว' },
};

export default async function PayrollRunPage({ searchParams }: { searchParams: SearchParams }) {
  const {
    m,
    msg,
    sev,
    branchId: rawBranchId,
    departmentId: rawDepartmentId,
    accountingGroupId: rawAccountingGroupId,
  } = await searchParams;
  const month = m && MONTH_RE.test(m) ? m : currentMonth();
  const branchId = asUuid(rawBranchId);
  const departmentId = asUuid(rawDepartmentId);
  const accountingGroupId = asUuid(rawAccountingGroupId);
  const hasFilter = Boolean(branchId || departmentId || accountingGroupId);
  // Suffix appended to the month-nav links so changing month keeps the active
  // branch/department/group filter (the ReportFilters side preserves `m` likewise).
  const filterQs =
    (branchId ? `&branchId=${branchId}` : '') +
    (departmentId ? `&departmentId=${departmentId}` : '') +
    (accountingGroupId ? `&accountingGroupId=${accountingGroupId}` : '');

  const { user } = await requireGlobalPermission('payroll.read');
  const [mayRun, mayPublish] = await Promise.all([
    canDo(user, 'payroll.run'),
    canDo(user, 'payroll.publish'),
  ]);

  // Fetch the FULL month, unfiltered — the run actions (คำนวณ/เผยแพร่/ล็อก) are
  // month-wide, so their status counts and the "calculated N of M" note below
  // must reflect every row, not the filtered view (decision: branch/department
  // is a VIEW filter only). branchId/departmentId on the employee feed the
  // in-memory filter for the table + summary totals.
  const rows = await prisma.payroll.findMany({
    where: { month, ...WITHOUT_LEAVER_DRAFTS },
    orderBy: { employee: { firstName: 'asc' } },
    include: {
      employee: {
        select: {
          firstName: true,
          lastName: true,
          nickname: true,
          branchId: true,
          departmentId: true,
          accountingGroupId: true,
          user: { select: { lineUserId: true } },
        },
      },
    },
  });

  // The filtered view that drives the table + the summary-strip totals.
  const visibleRows = hasFilter
    ? rows.filter(
        (r) =>
          (!branchId || r.employee.branchId === branchId) &&
          (!departmentId || r.employee.departmentId === departmentId) &&
          (!accountingGroupId || r.employee.accountingGroupId === accountingGroupId),
      )
    : rows;

  const [activeEmployees, options, cutoff, accountingGroups, cutoffRules, reasonSuggestions] =
    await Promise.all([
      prisma.employee.count({ where: { status: { not: 'Archived' } } }),
      // Payroll's branch filter is out of scope for B5 (no `permitted` here) —
      // pass 'all' to preserve current unfiltered behavior.
      loadReportFilterOptions('all'),
      // Same cutoff the reports pages resolve their period from, so the range
      // shown here is provably the identical window (C8).
      loadReportCutoff(branchId),
      // Account groups (ค่าใช้จ่ายบริษัท / จ่ายแทน-รับคืน) for the group filter —
      // payroll-only, so the option list is loaded here, not in ReportFilters.
      loadAccountingGroupOptions(),
      loadCutoffRules(),
      loadReasonSuggestions(),
    ]);
  // The concrete cutoff window this "month" covers (e.g. 27 พ.ค. – 26 มิ.ย.),
  // surfaced so it visibly matches the report period. Same in-range guard as
  // resolveReportPeriod (reports/period.ts) so an out-of-range/absent cutoff
  // degrades to no label instead of throwing on render — never a 500.
  const periodLabel = cutoff != null ? safePeriodLabel(month, cutoff) : null;
  // Unfiltered, the month holds several windows: list each branch whose own
  // window differs from the company one, so "เดือน" never hides that Central
  // Audio's October runs to the 31st.
  const branchPeriodLabels =
    !branchId && periodLabel
      ? [...cutoffRules.overridesByBranch.keys()]
          .map((id) => ({
            name: options.branches.find((b) => b.id === id)?.name,
            label: safePeriodLabel(month, cutoffRules.forBranch(id)),
          }))
          .filter((b): b is { name: string; label: string } =>
            Boolean(b.name && b.label && b.label !== periodLabel),
          )
      : [];

  // Frozen buckets straight off the persisted row — NO engine call.
  const frozenOf = (r: (typeof rows)[number]): FrozenSlipVM => ({
    incomeBase: r.incomeBase.toFixed(2),
    incomeAllowance: r.incomeAllowance.toFixed(2),
    incomeOt: r.incomeOt.toFixed(2),
    incomeLeavePayout: r.incomeLeavePayout.toFixed(2),
    incomeOther: r.incomeOther.toFixed(2),
    deductSso: r.deductSso.toFixed(2),
    deductAttendance: r.deductAttendance.toFixed(2),
    deductLeave: r.deductLeave.toFixed(2),
    deductAdvance: r.deductAdvance.toFixed(2),
    deductDebt: r.deductDebt.toFixed(2),
    deductOther: r.deductOther.toFixed(2),
    netPay: r.netPay.toFixed(2),
  });

  // Stale-draft detection: a Draft row is "stale" when recomputing it now
  // (same engine คำนวณใหม่ uses) yields different numbers — i.e. its inputs
  // (ลงเวลา / ลา / เบิก / เงินเพิ่ม-ลด / ฐานเงินเดือน / ตั้งค่า) changed since the
  // last คำนวณ. Only Draft rows can drift; Published/Locked are frozen.
  // Wrapped defensively so a calc hiccup never blanks the whole page.
  const hasDraft = rows.some((r) => r.status === 'Draft');
  const fresh = hasDraft ? await previewPayrollDrafts(month).catch(() => null) : null;
  const staleIds = new Set(
    rows
      .filter((r) => {
        if (r.status !== 'Draft' || !fresh) return false;
        const f = fresh.get(r.employeeId);
        if (!f) return false;
        return (
          r.incomeBase.toFixed(2) !== f.incomeBase.toFixed(2) ||
          r.incomeAllowance.toFixed(2) !== f.incomeAllowance.toFixed(2) ||
          r.incomeOt.toFixed(2) !== f.incomeOt.toFixed(2) ||
          r.incomeLeavePayout.toFixed(2) !== f.incomeLeavePayout.toFixed(2) ||
          r.incomeOther.toFixed(2) !== f.incomeOther.toFixed(2) ||
          r.deductSso.toFixed(2) !== f.deductSso.toFixed(2) ||
          r.deductAdvance.toFixed(2) !== f.deductAdvance.toFixed(2) ||
          r.deductAttendance.toFixed(2) !== f.deductAttendance.toFixed(2) ||
          r.deductLeave.toFixed(2) !== f.deductLeave.toFixed(2) ||
          r.deductDebt.toFixed(2) !== f.deductDebt.toFixed(2) ||
          r.deductOther.toFixed(2) !== f.deductOther.toFixed(2) ||
          // deductTax must be compared EXPLICITLY — the netPay backstop below
          // cannot cover it. Every other bucket feeds netPay, which is why that
          // backstop works; deductTax is the first that does not. Under
          // นายจ้างออกภาษีให้ the company bears the tax, so the figure can change
          // while netPay stays identical, and an edited tax amount would leave
          // the draft reading as fresh and never be recalculated.
          r.deductTax.toFixed(2) !== f.deductTax.toFixed(2) ||
          // Backstop: netPay is the sum of every bucket, so comparing it flags
          // drift in a component nobody remembered to add to the list above.
          // incomeAllowance was exactly that gap — a row whose allowance had
          // changed matched on all eight compared fields and read as fresh.
          r.netPay.toFixed(2) !== f.netPay.toFixed(2)
        );
      })
      .map((r) => r.id),
  );
  // Count over the visible (filtered) view so the banner matches what's shown.
  const staleVisibleCount = visibleRows.filter((r) => staleIds.has(r.id)).length;

  // Adjustments applying to this month, grouped per employee — feeds the
  // per-row "เพิ่ม/ลด" modal so the admin sees + manages them in place.
  const monthAdjustments = await prisma.payrollAdjustment.findMany({
    where: {
      startMonth: { lte: month },
      OR: [{ endMonth: null }, { endMonth: { gte: month } }],
      deletedAt: null,
    },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      employeeId: true,
      kind: true,
      reason: true,
      amount: true,
      startMonth: true,
      endMonth: true,
    },
  });
  const adjByEmployee = new Map<string, RowAdjustment[]>();
  for (const a of monthAdjustments) {
    const label =
      a.endMonth === null
        ? `${monthLabelTh(a.startMonth)} เป็นต้นไป`
        : a.endMonth === a.startMonth
          ? monthLabelTh(a.startMonth)
          : `${monthLabelTh(a.startMonth)} – ${monthLabelTh(a.endMonth)}`;
    const list = adjByEmployee.get(a.employeeId) ?? [];
    list.push({
      id: a.id,
      kind: a.kind,
      reason: a.reason,
      amountLabel: formatTHB2(a.amount.toNumber()),
      windowLabel: label,
    });
    adjByEmployee.set(a.employeeId, list);
  }

  // The "เงินเพิ่ม" column and its total are every income component EXCEPT the
  // base, which has its own column. Derived from INCOME_COMPONENTS rather than
  // spelled out, so a component added to that list shows up here instead of
  // silently vanishing from the column while still landing in netPay — which is
  // precisely what incomeAllowance did.
  const INCOME_EXTRAS = INCOME_COMPONENTS.filter((k) => k !== 'incomeBase');
  const incomeExtrasOf = (r: (typeof rows)[number]) =>
    INCOME_EXTRAS.reduce((acc, k) => acc + r[k].toNumber(), 0);

  // Totals follow the filtered view (decision: view filter — see above).
  const sum = (pick: (r: (typeof rows)[number]) => number) =>
    visibleRows.reduce((acc, r) => acc + pick(r), 0);
  const totals = {
    incomeBase: sum((r) => r.incomeBase.toNumber()),
    incomeOther: sum(incomeExtrasOf),
    deductSso: sum((r) => r.deductSso.toNumber()),
    deductions: sum(
      (r) =>
        r.deductAdvance.toNumber() +
        r.deductAttendance.toNumber() +
        r.deductLeave.toNumber() +
        r.deductDebt.toNumber() +
        r.deductOther.toNumber(),
    ),
    netPay: sum((r) => r.netPay.toNumber()),
  };

  const statusCounts = {
    Draft: rows.filter((r) => r.status === 'Draft').length,
    Published: rows.filter((r) => r.status === 'Published').length,
    Locked: rows.filter((r) => r.status === 'Locked').length,
  };

  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: 'employee',
      header: 'พนักงาน',
      cell: (r) => (
        <span className="font-medium text-ink-1">
          {r.employee.firstName} {r.employee.lastName}
          {r.employee.nickname ? ` (${r.employee.nickname})` : ''}
        </span>
      ),
    },
    {
      key: 'base',
      header: 'ฐานเงินเดือน',
      cell: (r) => (
        <span className="font-mono text-ink-2">{formatTHB2(r.incomeBase.toNumber())}</span>
      ),
    },
    {
      key: 'incomeOther',
      header: 'เงินเพิ่ม',
      cell: (r) => {
        const total = incomeExtrasOf(r);
        return total === 0 ? (
          <span className="text-xs text-ink-4">—</span>
        ) : (
          <span className="font-mono text-emerald-700">+{formatTHB2(total)}</span>
        );
      },
    },
    {
      key: 'sso',
      header: 'ประกันสังคม',
      cell: (r) =>
        r.deductSso.isZero() ? (
          <span className="text-xs text-ink-4">—</span>
        ) : (
          <span className="font-mono text-ink-2">-{formatTHB2(r.deductSso.toNumber())}</span>
        ),
    },
    {
      key: 'otherDeducts',
      header: 'รายการหัก',
      cell: (r) => {
        const lines = deductionBreakdown({
          advance: r.deductAdvance.toNumber(),
          attendance: r.deductAttendance.toNumber(),
          leave: r.deductLeave.toNumber(),
          debt: r.deductDebt.toNumber(),
          other: r.deductOther.toNumber(),
        });
        if (lines.length === 0) return <span className="text-xs text-ink-4">—</span>;
        const v = lines.reduce((acc, l) => acc + l.amount, 0);
        return (
          <div>
            <span className="font-mono text-red-700">-{formatTHB2(v)}</span>
            {/* Inline breakdown so the total reconciles at a glance (e.g. why a
                ฿9,200 advance shows as ฿9,700 — a ฿500 absence). Single-bucket
                rows show just the label, since the amount equals the total. */}
            <span className="mt-0.5 block text-[10px] leading-tight text-ink-4">
              {lines.length === 1 ? lines[0]?.label : deductionBreakdownLabel(lines)}
            </span>
          </div>
        );
      },
    },
    {
      key: 'net',
      header: 'สุทธิ',
      // Negative net (deductions exceed pay) is legal in the calc but almost
      // always a data problem — paint it red so the admin catches it before
      // pressing เผยแพร่.
      cell: (r) => (
        <span
          className={`font-mono font-semibold ${r.netPay.isNegative() ? 'text-red-700' : 'text-ink-1'}`}
        >
          {formatTHB2(r.netPay.toNumber())}
          {r.netPay.isNegative() && (
            <span className="ml-1 align-middle text-[10px] font-bold text-red-700">⚠ ติดลบ</span>
          )}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'สถานะ',
      cell: (r) => {
        const info = STATUS_INFO[r.status];
        return (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {info ? <StatusBadge status={info.key}>{info.label}</StatusBadge> : null}
            {staleIds.has(r.id) && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                ⚠ ต้องคำนวณใหม่
              </span>
            )}
          </span>
        );
      },
    },
  ];

  return (
    <div className="p-4">
      <PageHeader
        breadcrumb="การเงิน"
        title="เงินเดือน"
        subtitle="คำนวณ ตรวจสอบ และเผยแพร่สลิปเงินเดือนรายเดือน"
        actions={
          <Link href="/admin/payroll/adjustments">
            <Button variant="secondary">เงินเพิ่ม / เงินลด</Button>
          </Link>
        }
      />

      {/* Month nav + branch/department filter. The month nav keeps its own
          href (the filter component preserves `m` on its side, so both stay
          in sync). */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {/* Month nav — same compound control as /admin/attendance */}
        <div className="inline-flex items-center rounded-lg border border-line bg-surface">
          <Link
            href={`/admin/payroll?m=${shiftMonth(month, -1)}${filterQs}`}
            className="px-2 py-1.5 text-sm text-ink-3 transition hover:bg-surface-hover hover:text-ink-1"
            aria-label="เดือนก่อน"
          >
            ‹
          </Link>
          <span className="border-x border-line px-3 py-1.5 text-xs font-semibold text-ink-1">
            {monthLabelTh(month)}
          </span>
          <Link
            href={`/admin/payroll?m=${shiftMonth(month, 1)}${filterQs}`}
            className="px-2 py-1.5 text-sm text-ink-3 transition hover:bg-surface-hover hover:text-ink-1"
            aria-label="เดือนถัดไป"
          >
            ›
          </Link>
        </div>
        {/* Concrete cutoff window — same period the reports pages resolve from
            PayrollConfig.cutoffDay, so "เดือน" here ties out with รายงาน. */}
        {periodLabel && (
          <span className="text-xs text-ink-3">
            รอบจ่าย <span className="font-medium text-ink-2">{periodLabel}</span>
            {branchPeriodLabels.map((b) => (
              <span key={b.name}>
                {' · '}
                {b.name} <span className="font-medium text-ink-2">{b.label}</span>
              </span>
            ))}
          </span>
        )}
        <ReportFilters
          period={{ m: month }}
          branchId={branchId ?? ''}
          departmentId={departmentId ?? ''}
          q=""
          branches={options.branches}
          departments={options.departments}
          showSearch={false}
          accountingGroupId={accountingGroupId ?? ''}
          accountingGroups={accountingGroups}
        />
      </div>

      {msg &&
        (sev === 'alert' ? (
          // Same amber/`role="alert"` treatment as the stale-draft warning
          // below — reused deliberately (Defect 5) rather than inventing a
          // third variant, so a partial publish or a failure can never read
          // as the unqualified green success below.
          <div
            role="alert"
            className="mb-4 flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3"
          >
            <span aria-hidden="true" className="text-lg leading-none">
              ⚠️
            </span>
            <p className="min-w-0 text-sm font-semibold text-amber-900">
              {decodeURIComponent(msg)}
            </p>
          </div>
        ) : (
          <div
            role="status"
            className="mb-4 rounded-lg bg-success-soft px-4 py-3 text-sm text-success-deep"
          >
            {decodeURIComponent(msg)}
          </div>
        ))}

      {/* Stale-draft warning — data changed since the last คำนวณ, so the draft
          numbers are out of date until recalculated. Made deliberately loud. */}
      {staleVisibleCount > 0 && (
        <div
          role="alert"
          className="mb-4 flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3"
        >
          <span aria-hidden="true" className="text-lg leading-none">
            ⚠️
          </span>
          <div className="min-w-0 text-sm">
            <p className="font-semibold text-amber-900">
              ข้อมูลเปลี่ยนแปลงหลังคำนวณ — ตัวเลขฉบับร่างยังไม่อัปเดต ({staleVisibleCount} รายการ)
            </p>
            <p className="mt-0.5 text-amber-800">
              มีการแก้ไขข้อมูล (ลงเวลา / ลา / เบิก / เงินเพิ่ม-ลด) หลังจากกด “คำนวณ” ครั้งล่าสุด
              {mayRun ? ' — กรุณากด “คำนวณใหม่ (ฉบับร่าง)” ด้านล่างเพื่ออัปเดต' : ''}
            </p>
          </div>
        </div>
      )}

      {/* Summary strip — company totals for the month. 5-up only at xl: at lg
          the sidebar claims ~290px, so five text-3xl baht figures would overflow
          — stay 3-up until there's real width.

          Hidden until the month has been calculated. Before that every figure is
          ฿0, and five large colour-coded zeros are the biggest thing on the page
          while carrying no information — they read as "the payroll is empty"
          rather than "not run yet", and push the one action that matters below
          the fold on a phone. The empty state below says it in words instead.

          `เงินสุทธิรวม` spans the row at the narrow breakpoints: five cards in a
          2- or 3-column grid otherwise orphan a ragged tail, and net pay is the
          figure worth the extra width. */}
      {rows.length > 0 && (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          <StatCard label="ฐานเงินเดือนรวม" value={formatTHB(totals.incomeBase)} />
          <StatCard
            label="เงินเพิ่มรวม"
            value={<span className="text-success-deep">{formatTHB(totals.incomeOther)}</span>}
          />
          <StatCard label="ประกันสังคมรวม" value={formatTHB(totals.deductSso)} />
          <StatCard
            label="รายการหักรวม"
            value={<span className="text-danger-deep">{formatTHB(totals.deductions)}</span>}
          />
          <div className="col-span-2 xl:col-span-1">
            <StatCard
              label="เงินสุทธิรวม"
              value={<span className="text-primary-700">{formatTHB(totals.netPay)}</span>}
              hint={`พนักงาน ${visibleRows.length} คน${hasFilter ? ' (กรองแล้ว)' : ''}`}
            />
          </div>
        </div>
      )}

      {/* Run actions */}
      <div className="mb-6 flex flex-wrap items-center gap-3">
        {/* Recalculate only. The first run is offered by the empty state below,
            which explains what has not happened yet; showing both put two
            identical `คำนวณเงินเดือน` buttons on screen with nothing to say
            which was canonical. */}
        {mayRun && rows.length > 0 && (
          <RunActionForm
            action={calculatePayrollAction}
            month={month}
            label="คำนวณใหม่ (ฉบับร่าง)"
            pendingLabel="กำลังคำนวณเงินเดือน…"
            variant="secondary"
            attention={staleVisibleCount > 0}
          />
        )}
        {mayPublish && statusCounts.Draft > 0 && (
          <RunActionForm
            action={publishPayrollAction}
            month={month}
            label={`เผยแพร่สลิป (${statusCounts.Draft} คน)`}
            pendingLabel="กำลังเผยแพร่สลิป…"
            variant="primary"
            confirm={{
              title: 'เผยแพร่สลิปทั้งงวด?',
              // Publishing sends no LINE message (dropped 2026-07-19, 87f9545d — quota):
              // employees open the slip from the LINE menu. Say exactly that.
              description: `เผยแพร่สลิป ${statusCounts.Draft} คน — พนักงานเปิดดูได้จากเมนูสลิปใน LINE ทันที ระบบไม่ส่งข้อความแจ้ง — ดำเนินการแล้วย้อนกลับไม่ได้`,
              confirmLabel: 'เผยแพร่ทั้งหมด',
            }}
          />
        )}
        {mayPublish && statusCounts.Published > 0 && (
          <RunActionForm
            action={lockPayrollAction}
            month={month}
            label={`ล็อกงวด (${statusCounts.Published} คน)`}
            pendingLabel="กำลังล็อกงวด…"
            variant="secondary"
          />
        )}
        {rows.length > 0 && (
          <a
            href={`/admin/payroll/reconcile?m=${month}`}
            className={`inline-flex items-center justify-center rounded-lg border px-4 py-2 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/30 ${
              statusCounts.Draft > 0
                ? 'border-primary-500 bg-primary-50 text-primary-700 hover:bg-primary-100'
                : 'border-line-strong bg-surface text-ink-2 hover:bg-surface-hover'
            }`}
          >
            ตรวจสอบ
          </a>
        )}
        {statusCounts.Published + statusCounts.Locked > 0 && (
          // Bulk zip export — plain `<a download>` is enough (server component,
          // no client state needed). Exports the whole month within the
          // caller's permitted branches; the page's branch/department/group
          // filters above are a VIEW filter only and are not applied here
          // (same non-goal as the run actions, which are month-wide too).
          <a
            href={`/admin/payroll/payslips-zip?m=${month}`}
            download
            className="inline-flex items-center justify-center rounded-lg border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink-2 transition hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/30"
          >
            ดาวน์โหลดสลิปทั้งหมด (.zip)
          </a>
        )}
        <p className="text-xs text-ink-3">
          พนักงานทั้งหมด {activeEmployees} คน · คำนวณแล้ว {rows.length} คน
          {statusCounts.Published > 0 ? ` · เผยแพร่แล้ว ${statusCounts.Published}` : ''}
          {statusCounts.Locked > 0 ? ` · ล็อกแล้ว ${statusCounts.Locked}` : ''}
        </p>
      </div>

      <ResponsiveTable
        columns={columns}
        rows={visibleRows}
        rowKey={(r) => r.id}
        minWidth="md:min-w-[64rem]"
        actions={(r) => (
          <div className="flex items-center justify-start gap-2">
            <RowDetail
              employeeName={`${r.employee.firstName} ${r.employee.lastName}`}
              status={r.status as 'Draft' | 'Published' | 'Locked'}
              monthLabel={monthLabelTh(month)}
              month={month}
              employeeId={r.employeeId}
              loadDetail={loadPayrollRowDetailAction}
              frozen={r.status === 'Draft' ? null : frozenOf(r)}
              canPublish={mayPublish}
              publishAction={publishOnePayrollAction}
              lineLinked={r.employee.user?.lineUserId != null}
              resendAction={resendPayslipNotificationAction}
            />
            {r.status === 'Draft' && mayRun ? (
              <RowAdjust
                employeeId={r.employeeId}
                employeeName={`${r.employee.firstName} ${r.employee.lastName}`}
                month={month}
                monthLabel={monthLabelTh(month)}
                adjustments={adjByEmployee.get(r.employeeId) ?? []}
                reasonSuggestions={reasonSuggestions}
                createAction={createRowAdjustment}
                deleteAction={deleteRowAdjustment}
              />
            ) : null}
          </div>
        )}
        empty={
          // The month has rows but the filter excluded them all → tell the
          // admin it's the filter, not a missing payroll run (no calc button).
          hasFilter && rows.length > 0 ? (
            <div className="surface">
              <EmptyState title="ไม่มีพนักงานตรงกับตัวกรองที่เลือก" />
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                title={`ยังไม่ได้คำนวณเงินเดือนเดือน ${monthLabelTh(month)}`}
                hint={periodLabel ? `รอบจ่าย ${periodLabel}` : undefined}
                action={
                  mayRun ? (
                    <RunActionForm
                      action={calculatePayrollAction}
                      month={month}
                      label="คำนวณเงินเดือน"
                      pendingLabel="กำลังคำนวณเงินเดือน…"
                      variant="secondary"
                    />
                  ) : undefined
                }
              />
            </div>
          )
        }
      />
    </div>
  );
}
