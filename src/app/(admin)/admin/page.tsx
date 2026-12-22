/**
 * Admin dashboard — pending-work snapshot.
 *
 * Per docs/v1/screens/admin.md (S-A1 spec): four KPI cards at the top
 * surfacing today's action items, plus two side-by-side panels showing
 * (a) the top pending requests for inbox triage and (b) who's on leave
 * today for branch-coverage planning.
 *
 * All KPIs are computed via one Promise.all so the dashboard renders in
 * a single DB round-trip's wall-time. Each card links to its drill-in
 * inbox; admins should be able to land here, scan, and click straight
 * into the action they need to take.
 */

import { ArrowRight, ChevronRight, Users } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ActionLink } from '@/components/ui/action-link';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { KpiHero } from '@/components/ui/kpi-hero';
import { PageHeader } from '@/components/ui/page-header';
import { Pill } from '@/components/ui/pill';
import { StatCard } from '@/components/ui/stat-card';
import { bangkokDateUtcMidnight, isClosedDay } from '@/lib/attendance/date';
import { isScheduledWorkday } from '@/lib/attendance/schedule';
import { requireAdminArea } from '@/lib/auth/admin-area';
import { firstAccessibleAdminPath } from '@/lib/auth/admin-landing';
import { ADMIN_LINE_LINK_ENABLED } from '@/lib/auth/admin-line-feature';
import { permittedBranchesFromAssignments } from '@/lib/auth/branch-scope';
import { canDo, getUserAssignments } from '@/lib/auth/check-permission';
import { prisma } from '@/lib/db/prisma';
import { employeesWithoutSchedule } from '@/lib/employee/no-schedule';
import { formatClock } from '@/lib/i18n/format';
import { holidayAppliesToBranch, isCompanyHoliday } from '@/lib/leave/holiday-scope';
import { getOrgCalendarData } from '@/lib/leave/team-calendar';
import { currentMonthYM, parseMonth } from '@/lib/leave/team-calendar-shape';
import { partialUnitSuffixTh } from '@/lib/leave/units';
import { DashboardCalendarSummary } from './_calendar/dashboard-calendar-summary';
import { MergeNudge } from './_components/merge-nudge';
import { loadDashboardStats } from './_load-dashboard-stats';

/**
 * Re-render the dashboard at most every 30 seconds.
 *
 * The KPIs (pending counts, on-leave-today, recent activity) are SHARED
 * across all admins — there's no per-user personalization on this page.
 * So a fresh /admin hit from Admin A returns the same HTML to Admin B
 * if it's been less than 30s since the last server render.
 *
 * Cost: counts can be up to 30s stale. Acceptable trade-off — admins
 * scanning the dashboard don't notice a 30s lag on "3 pending → 4 pending",
 * but DO notice a 1.5s page load every time they navigate here.
 *
 * Real-time-ness for urgent events still works: the bell + live board
 * use Supabase Realtime push, not page polling. The dashboard cards
 * are decoration — admins click through to the inbox for the real view.
 */
export const revalidate = 30;

function formatRangeShort(start: Date, end: Date): string {
  const opts: Intl.DateTimeFormatOptions = {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  };
  const sameDay =
    start.getUTCFullYear() === end.getUTCFullYear() &&
    start.getUTCMonth() === end.getUTCMonth() &&
    start.getUTCDate() === end.getUTCDate();
  if (sameDay) return start.toLocaleDateString('th-TH', opts);
  return `${start.toLocaleDateString('th-TH', opts)}–${end.toLocaleDateString('th-TH', opts)}`;
}

function formatMoney(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return new Intl.NumberFormat('th-TH', {
    style: 'currency',
    currency: 'THB',
    maximumFractionDigits: 0,
  }).format(n);
}

function formatDateTimeShort(d: Date): string {
  return formatClock(d, 'th-TH', {
    timeZone: 'Asia/Bangkok',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default async function AdminHomePage() {
  const { user, permissions } = await requireAdminArea();
  if (!permissions.has('dashboard.read')) {
    redirect(firstAccessibleAdminPath(permissions));
  }
  const canViewLiveBoard = await canDo(user, 'attendance.live-board');

  const today = bangkokDateUtcMidnight(new Date());
  const todayYmd = today.toISOString().slice(0, 10);

  // Current Bangkok month for the compact calendar summary.
  const initialYm = currentMonthYM();
  const calMonth = parseMonth(initialYm);
  if (!calMonth) throw new Error('Could not parse current month — date system broken?');
  const assignments = await getUserAssignments(user.id);
  const calPermitted = permittedBranchesFromAssignments(assignments, 'dashboard.read');
  // Same scope as the roster read inside `loadDashboardStats` (attendance.read)
  // — the "ยังไม่มา" KPI below is built from that same roster, so the warning
  // about unscheduled employees must be scoped identically to stay consistent.
  const attPermitted = permittedBranchesFromAssignments(assignments, 'attendance.read');

  // Branch-scoped widget reads (extracted to `_load-dashboard-stats` so they are
  // testable end-to-end) run in parallel with the self-user, holiday, and
  // calendar lookups. `me` decides the "link your employee account" card;
  // `todayHoliday` and the calendar are not employee-linked branch reads.
  const [stats, me, todayHoliday, initialCalendar, missingSchedule] = await Promise.all([
    loadDashboardStats({ assignments, today }),
    prisma.user.findUnique({
      where: { id: user.id },
      select: { employee: { select: { id: true } }, mergePromptDismissedAt: true },
    }),
    prisma.holiday.findFirst({
      where: { date: today, archivedAt: null },
      select: { name: true, branchIds: true },
    }),
    getOrgCalendarData({
      monthStart: calMonth.start,
      monthEnd: calMonth.end,
      permitted: calPermitted,
    }),
    // Same shared query as the employees list + live board — the ONLY source
    // of truth for "who lacks a schedule". Reused here (not re-derived) so
    // this dashboard's warning can never disagree with those other surfaces.
    employeesWithoutSchedule(attPermitted),
  ]);
  const {
    pendingLeaveCount,
    pendingAdvanceCount,
    checkedInTodayRows,
    activeEmployees,
    onLeaveTodayRows,
    pendingLeaveRecent,
    pendingAdvanceRecent,
    onLeaveToday,
  } = stats;

  // Show the "link your employee account" card only to pure admins (no Employee
  // row) who haven't dismissed it. The layout already enforced Admin/Superadmin,
  // so we only need the employee + dismissed checks here.
  // Gated off while the admin LINE experience is disabled (ADMIN_LINE_LINK_ENABLED).
  const showMergeCard =
    ADMIN_LINE_LINK_ENABLED &&
    me !== null &&
    me.employee === null &&
    me.mergePromptDismissedAt === null;

  const checkedInTodayCount = checkedInTodayRows.length;
  const onLeaveTodayCount = onLeaveTodayRows.length;
  const busyToday = new Set([
    ...checkedInTodayRows.map((r) => r.employeeId),
    ...onLeaveTodayRows.map((r) => r.employeeId),
  ]);
  const companyHoliday = todayHoliday && isCompanyHoliday(todayHoliday) ? todayHoliday : null;

  // Schedule-aware "expected today" set: employees whose WorkSchedule (or the
  // company default) makes today a working day — so a Mon/Wed/Fri worker isn't
  // counted on a Saturday.
  const todayDow = today.getUTCDay();
  const scheduledTodayIds = new Set(
    activeEmployees
      .filter((e) =>
        isScheduledWorkday(
          e.workSchedule?.days.map((d) => d.dayOfWeek),
          todayDow,
          !!todayHoliday && holidayAppliesToBranch(todayHoliday, e.branchId),
        ),
      )
      .map((e) => e.id),
  );
  // Closed on a company holiday, or on a Sunday when nobody is scheduled. A
  // branch-only closure only takes that branch's staff out of the set above.
  const closedToday = isClosedDay(today, companyHoliday !== null) && scheduledTodayIds.size === 0;
  // "ยังไม่มา" = scheduled-today employees who aren't already busy (checked-in/leave).
  const notCheckedInCount = [...scheduledTodayIds].filter((id) => !busyToday.has(id)).length;
  // KPI denominator = everyone expected today = scheduled ∪ actually-checked-in
  // (the union keeps "เข้างานแล้ว X%" from exceeding 100% on an unscheduled day).
  const activeEmployeeCount = new Set([
    ...scheduledTodayIds,
    ...checkedInTodayRows.map((r) => r.employeeId),
  ]).size;

  // Merge leave + advance pending into a unified chronological list (top 5).
  type PendingRow =
    | {
        kind: 'leave';
        id: string;
        createdAt: Date;
        title: string;
        subtitle: string;
        href: string;
      }
    | {
        kind: 'advance';
        id: string;
        createdAt: Date;
        title: string;
        subtitle: string;
        href: string;
      };

  const pendingRows: PendingRow[] = [
    ...pendingLeaveRecent.map<PendingRow>((r) => ({
      kind: 'leave',
      id: r.id,
      createdAt: r.createdAt,
      title: `${r.employee.firstName} ${r.employee.lastName}${
        r.employee.nickname ? ` (${r.employee.nickname})` : ''
      }`,
      subtitle: `${r.leaveType.name} • ${formatRangeShort(r.startDate, r.endDate)}${partialUnitSuffixTh(r.unit, r.startTime, r.endTime)}`,
      href: '/admin/leave',
    })),
    ...pendingAdvanceRecent.map<PendingRow>((r) => ({
      kind: 'advance',
      id: r.id,
      createdAt: r.requestedAt,
      title: `${r.employee.firstName} ${r.employee.lastName}${
        r.employee.nickname ? ` (${r.employee.nickname})` : ''
      }`,
      subtitle: `เบิก ${formatMoney(r.amount)}`,
      href: '/admin/advance',
    })),
  ]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 3);

  const todayLabel = new Date().toLocaleDateString('th-TH', {
    timeZone: 'Asia/Bangkok',
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  return (
    <div className="p-4">
      <PageHeader
        breadcrumb="ภาพรวม"
        title="ภาพรวม"
        subtitle={`${todayLabel} · ภาพรวมทุกสาขา`}
        actions={
          closedToday ? (
            <Pill variant="neutral">
              {companyHoliday ? `วันหยุด: ${companyHoliday.name}` : 'วันอาทิตย์'}
            </Pill>
          ) : (
            <Pill variant="approved">● ระบบปกติ</Pill>
          )
        }
      />

      {showMergeCard && <MergeNudge />}

      {/* Full-width, OUTSIDE the KPI grid on purpose. Nested inside the
          hero's grid column it overflowed that column's box (KpiHero is
          h-full) and the neighbouring stat grid painted straight over it —
          the warning was in the DOM but invisible on screen. It also reads
          better here: it qualifies the whole "ยังไม่มา" figure, not just
          one card, and matches where /admin/employees puts the same alert. */}
      {missingSchedule.length > 0 && (
        <p
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <span>
            <span className="font-medium">{missingSchedule.length} คน</span> ยังไม่ได้ตั้งตารางงาน
            อาจทำให้ตัวเลข "ยังไม่มา" คลาดเคลื่อน
          </span>
          {/* Lifted out of the sentence rather than left inline: a bordered
              button mid-paragraph breaks the line it sits in, and the reader
              has to finish the sentence before the action makes sense. */}
          <ActionLink href="/admin/employees" label="ดูรายชื่อ" icon={Users} className="shrink-0" />
        </p>
      )}

      {/* Attendance hero + pending-count stats */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <KpiHero
            checkedIn={checkedInTodayCount}
            notCheckedIn={notCheckedInCount}
            total={activeEmployeeCount}
            leave={onLeaveTodayCount}
            checkedInHref={canViewLiveBoard ? '/admin/attendance/live?filter=checkedin' : undefined}
            notCheckedInHref={
              canViewLiveBoard ? '/admin/attendance/live?filter=notcheckedin' : undefined
            }
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
          <Link
            href="/admin/leave"
            className="block rounded-xl transition hover:-translate-y-0.5 hover:shadow-cta"
          >
            <StatCard
              label="คำขอลา รออนุมัติ"
              value={pendingLeaveCount}
              // NOT an ActionLink: the whole StatCard is already wrapped in a
              // <Link>, and a button or anchor inside an anchor is invalid and
              // gives a screen reader two nested targets for one destination.
              // It gets the icon so it still reads as an affordance, and stays
              // inert markup so the card keeps being the single hit area.
              hint={
                <span className="inline-flex items-center gap-1 font-medium text-primary-700">
                  ไปจัดการ
                  <ChevronRight size={13} aria-hidden={true} />
                </span>
              }
            />
          </Link>
          <Link
            href="/admin/advance"
            className="block rounded-xl transition hover:-translate-y-0.5 hover:shadow-cta"
          >
            <StatCard
              label="คำขอเบิก รออนุมัติ"
              value={pendingAdvanceCount}
              // NOT an ActionLink: the whole StatCard is already wrapped in a
              // <Link>, and a button or anchor inside an anchor is invalid and
              // gives a screen reader two nested targets for one destination.
              // It gets the icon so it still reads as an affordance, and stays
              // inert markup so the card keeps being the single hit area.
              hint={
                <span className="inline-flex items-center gap-1 font-medium text-primary-700">
                  ไปจัดการ
                  <ChevronRight size={13} aria-hidden={true} />
                </span>
              }
            />
          </Link>
        </div>
      </div>

      {/* Two-column action panels */}
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex items-center justify-between">
            <CardTitle>คำขอที่รอดำเนินการ</CardTitle>
            {pendingLeaveCount + pendingAdvanceCount > pendingRows.length && (
              <ActionLink href="/admin/leave" label="ดูทั้งหมด" icon={ArrowRight} />
            )}
          </CardHeader>
          <CardBody className="!p-0">
            {pendingRows.length === 0 ? (
              <EmptyState title="ไม่มีคำขอที่รอดำเนินการ ✨" hint="ทุกคำขอได้รับการตัดสินใจแล้ว" />
            ) : (
              <ul className="divide-y divide-line-soft">
                {pendingRows.map((r) => (
                  <li key={`${r.kind}:${r.id}`}>
                    <Link
                      href={r.href}
                      className="flex items-start justify-between gap-3 px-5 py-3 transition hover:bg-surface-hover"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <Pill variant={r.kind === 'leave' ? 'leave' : 'pending'}>
                            {r.kind === 'leave' ? 'ลา' : 'เบิก'}
                          </Pill>
                          <p className="truncate text-sm font-medium text-ink-1">{r.title}</p>
                        </div>
                        <p className="mt-0.5 text-xs text-ink-3">{r.subtitle}</p>
                      </div>
                      <p className="shrink-0 text-[10px] text-ink-4">
                        {formatDateTimeShort(r.createdAt)}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              ลาวันนี้ <span className="tabular text-ink-3">({onLeaveToday.length})</span>
            </CardTitle>
          </CardHeader>
          <CardBody className="!p-0">
            {onLeaveToday.length === 0 ? (
              <p className="px-5 py-6 text-sm text-ink-3">
                ไม่มีพนักงานลาวันนี้
                {closedToday ? (companyHoliday ? ` — ${companyHoliday.name}` : ' — วันอาทิตย์') : ''}
              </p>
            ) : (
              <ul className="divide-y divide-line-soft">
                {onLeaveToday.map((a) => (
                  <li key={a.id} className="flex items-start justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink-1">
                        {a.employee.firstName} {a.employee.lastName}
                        {a.employee.nickname && (
                          <span className="text-ink-3"> ({a.employee.nickname})</span>
                        )}
                      </p>
                      <p className="mt-0.5 text-xs text-ink-3">
                        {a.leaveRequest?.leaveType.name ?? 'ลา'}
                        {a.leaveRequest && (
                          <>
                            {' '}
                            • {formatRangeShort(a.leaveRequest.startDate, a.leaveRequest.endDate)}
                          </>
                        )}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>

      {/* Compact upcoming-leave/holiday agenda — full grid lives at /admin/calendar */}
      <div className="mt-4">
        <DashboardCalendarSummary data={initialCalendar} todayYmd={todayYmd} />
      </div>
    </div>
  );
}
