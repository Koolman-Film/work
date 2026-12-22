import type { Prisma } from '@prisma/client';
import Link from 'next/link';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { Pagination } from '@/components/ui/pagination';
import { type Column, ResponsiveTable } from '@/components/ui/responsive-table';
import { RowAction } from '@/components/ui/row-action';
import { StatusBadge, type StatusKey } from '@/components/ui/status-badge';
import { employeeBranchScope, getPermittedBranches } from '@/lib/auth/branch-scope';
import { requirePermission } from '@/lib/auth/check-permission';
import { prisma } from '@/lib/db/prisma';
import { employeesWithoutSchedule } from '@/lib/employee/no-schedule';
import { buildPageMeta, pageArgs, parsePageParam } from '@/lib/pagination';
import { signAttendancePhotoUrls } from '@/lib/storage/signed-urls';
import { EmployeeFilters, type EmployeeView } from './employee-filters';
import { Portrait } from './portrait';

/**
 * Max names shown inline in the "missing schedule" banner before collapsing
 * the rest into "และอีก N คน". Keeps the banner from growing unboundedly on
 * a branch with many unscheduled employees while still letting an admin jump
 * straight to the common case (a handful of stragglers) without paging.
 */
const MISSING_SCHEDULE_NAMES_CAP = 8;

/** Thai suffix for the salary-type enum, shown after the base salary. */
const SALARY_TYPE_TH: Record<string, string> = {
  Monthly: 'เดือน',
  Daily: 'วัน',
  Hourly: 'ชม.',
};

/**
 * Employee list with URL-driven filters: search (q), branch, department,
 * status. Default view shows non-archived employees; explicit
 * ?status=archived surfaces pasted-sphere employees.
 *
 * All filters compose — `?q=ตงค์&branchId=...&status=active` returns the
 * intersection. The where-clause builder below collects them into a
 * single Prisma WhereInput so the DB does the work.
 */

type SearchParams = Promise<{
  error?: string;
  q?: string;
  branchId?: string;
  departmentId?: string;
  status?: string;
  view?: string;
  page?: string;
}>;

/** Format Decimal/string baseSalary as ฿X,XXX */
function fmtMoney(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return new Intl.NumberFormat('th-TH', {
    style: 'currency',
    currency: 'THB',
    maximumFractionDigits: 0,
  }).format(n);
}

const STATUS_LABEL: Record<string, string> = {
  Probation: 'ทดลองงาน',
  Active: 'ปกติ',
  Archived: 'พ้นสภาพ',
};

const STATUS_KIND: Record<string, StatusKey> = {
  Probation: 'probation',
  Active: 'active',
  Archived: 'archived',
};

/**
 * Translate the `status` URL param to a Prisma where clause fragment.
 *
 *   ''         → default: archivedAt: null (non-archived; mixed Active +
 *                                            Probation)
 *   'active'   → status: 'Active'
 *   'probation'→ status: 'Probation'
 *   'archived' → status: 'Archived'
 */
function statusWhere(status: string): Prisma.EmployeeWhereInput {
  if (status === 'archived') return { status: 'Archived' };
  if (status === 'active') return { status: 'Active' };
  if (status === 'probation') return { status: 'Probation' };
  return { archivedAt: null };
}

export default async function EmployeeListPage({ searchParams }: { searchParams: SearchParams }) {
  const { user } = await requirePermission('employee.read');
  const permitted = await getPermittedBranches(user, 'employee.read');
  const sp = await searchParams;
  const error = sp.error;
  const q = sp.q?.trim() ?? '';
  const branchId = sp.branchId ?? '';
  const departmentId = sp.departmentId ?? '';
  const status = sp.status ?? '';
  const view: EmployeeView = sp.view === 'list' ? 'list' : 'cards';
  const requestedPage = parsePageParam(sp.page);

  // Compose the Prisma where clause from all active filters. The base is
  // the status filter (which sets either status= or archivedAt=null);
  // then we layer branch, department, and search on top.
  const where: Prisma.EmployeeWhereInput = { ...statusWhere(status) };
  if (branchId) where.branchId = branchId;
  if (departmentId) where.departmentId = departmentId;
  if (q) {
    where.OR = [
      { firstName: { contains: q, mode: 'insensitive' } },
      { lastName: { contains: q, mode: 'insensitive' } },
      { nickname: { contains: q, mode: 'insensitive' } },
    ];
  }
  // Branch-scope enforcement: restrict to the actor's permitted branches.
  // employeeBranchScope returns {} for 'all' (no-op) or { OR: [...] } for scoped.
  // We use AND to avoid clobbering the existing search OR above.
  const branchScopeFragment = employeeBranchScope(permitted);
  if (Object.keys(branchScopeFragment).length > 0) {
    where.AND = [branchScopeFragment];
  }

  // Single round-trip for the page of data, its total (for the pager), and the
  // dropdown options.
  const [employees, total, branches, departments, missing] = await Promise.all([
    prisma.employee.findMany({
      where,
      orderBy: [{ status: 'asc' }, { firstName: 'asc' }],
      ...pageArgs(requestedPage),
      select: {
        id: true,
        firstName: true,
        lastName: true,
        nickname: true,
        photoKey: true,
        status: true,
        salaryType: true,
        baseSalary: true,
        branch: { select: { name: true } },
        department: { select: { name: true } },
      },
    }),
    prisma.employee.count({ where }),
    prisma.branch.findMany({
      where: { archivedAt: null, ...(permitted === 'all' ? {} : { id: { in: permitted } }) },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    prisma.department.findMany({
      where: { archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    employeesWithoutSchedule(permitted),
  ]);

  const missingIds = new Set(missing.map((m) => m.id));
  const missingScheduleShown = missing.slice(0, MISSING_SCHEDULE_NAMES_CAP);
  const meta = buildPageMeta(total, requestedPage);

  // Preserve the active filters when paging; new filters reset to page 1
  // (EmployeeFilters builds its URL without a page param).
  function pageHref(p: number, v: EmployeeView = view): string {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (branchId) params.set('branchId', branchId);
    if (departmentId) params.set('departmentId', departmentId);
    if (status) params.set('status', status);
    if (v === 'list') params.set('view', 'list');
    if (p > 1) params.set('page', String(p));
    const qs = params.toString();
    return qs ? `/admin/employees?${qs}` : '/admin/employees';
  }

  const photoUrls = await signAttendancePhotoUrls(
    employees.map((e) => e.photoKey).filter((k): k is string => Boolean(k)),
  );

  type Emp = (typeof employees)[number];
  const noFilters = !q && !branchId && !departmentId && status !== 'archived';

  // The per-row `ไม่มีตารางงาน` badge only earns its place when it tells rows
  // apart. On a company that has never configured schedules it lands on EVERY
  // row — the densest column of the table repeating one fact the banner above
  // already states and names people for. A badge on 9 of 9 rows discriminates
  // nothing; on 2 of 9 it points straight at the work.
  const missingOnPage = employees.filter((e) => missingIds.has(e.id)).length;
  const showMissingScheduleBadge = missingOnPage > 0 && missingOnPage < employees.length;

  const columns: Column<Emp>[] = [
    {
      key: 'name',
      header: 'ชื่อ',
      cell: (e) => {
        const url = e.photoKey ? photoUrls.get(e.photoKey) : undefined;
        return (
          <div className="flex items-center gap-3">
            <Avatar name={e.nickname ?? e.firstName} src={url ?? null} size="lg" />
            <div>
              <div className="font-medium text-ink-1">
                {e.firstName} {e.lastName}
                {showMissingScheduleBadge && missingIds.has(e.id) && (
                  <span className="ml-2 whitespace-nowrap rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">
                    ไม่มีตารางงาน
                  </span>
                )}
              </div>
              {e.nickname && <div className="text-xs text-ink-3">({e.nickname})</div>}
            </div>
          </div>
        );
      },
    },
    { key: 'branch', header: 'สาขา', cell: (e) => e.branch.name },
    { key: 'department', header: 'แผนก', cell: (e) => e.department?.name ?? '—' },
    {
      key: 'salary',
      header: 'เงินเดือน',
      cell: (e) => (
        <span className="tabular">
          {fmtMoney(e.baseSalary)}
          <span className="ml-1 text-xs text-ink-4">
            /{SALARY_TYPE_TH[e.salaryType] ?? e.salaryType.toLowerCase()}
          </span>
        </span>
      ),
    },
    {
      key: 'status',
      header: 'สถานะ',
      cell: (e) => (
        <StatusBadge status={STATUS_KIND[e.status] ?? 'neutral'}>
          {STATUS_LABEL[e.status] ?? e.status}
        </StatusBadge>
      ),
    },
  ];

  const empty = (
    <div className="surface">
      <EmptyState
        title={
          status === 'archived'
            ? 'ยังไม่มีพนักงานพ้นสภาพ'
            : q || branchId || departmentId
              ? 'ไม่พบพนักงานที่ตรงกับตัวกรอง'
              : 'ยังไม่มีพนักงาน'
        }
        hint={noFilters ? 'เริ่มต้นด้วยการเพิ่มพนักงานคนแรก' : undefined}
        action={
          noFilters ? (
            <Link href="/admin/employees/new">
              <Button variant="secondary">+ เพิ่มพนักงานคนแรก</Button>
            </Link>
          ) : undefined
        }
      />
    </div>
  );

  return (
    <div className="p-4">
      <PageHeader
        breadcrumb="พนักงาน"
        title="พนักงาน"
        subtitle="จัดการบัญชี สิทธิ์ และการมอบหมายสาขาของพนักงานทุกคน"
        actions={
          <Link href="/admin/employees/new">
            <Button>+ เพิ่มพนักงาน</Button>
          </Link>
        }
      />

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger-deep"
        >
          {decodeURIComponent(error)}
        </div>
      )}

      <div className="mb-4">
        <EmployeeFilters
          initial={{ q, branchId, departmentId, status }}
          view={view}
          viewHref={{ cards: pageHref(meta.page, 'cards'), list: pageHref(meta.page, 'list') }}
          branches={branches}
          departments={departments}
          matchedCount={meta.total}
        />
      </div>

      {missing.length > 0 && (
        <div className="mb-4">
          <div
            role="status"
            className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            <p>
              พนักงาน {missing.length} คนยังไม่ได้ตั้งตารางงาน — ระบบจะนับว่าทำงาน จันทร์–เสาร์
              และอาจแจ้งว่ายังไม่เช็คอินผิดวัน
            </p>
            <p className="mt-1.5 leading-relaxed">
              {missingScheduleShown.map((m, i) => (
                <span key={m.id}>
                  <Link
                    href={`/admin/employees/${m.id}/edit`}
                    className="font-medium underline decoration-amber-400 underline-offset-2 hover:text-amber-950"
                  >
                    {m.name}
                  </Link>
                  <span className="text-amber-700"> ({m.branchName})</span>
                  {i < missingScheduleShown.length - 1 ? ', ' : ''}
                </span>
              ))}
              {missing.length > missingScheduleShown.length && (
                <span> และอีก {missing.length - missingScheduleShown.length} คน</span>
              )}
            </p>
          </div>
        </div>
      )}

      {view === 'cards' ? (
        employees.length === 0 ? (
          empty
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 2xl:grid-cols-5">
            {employees.map((e) => (
              <li key={e.id}>
                <Link
                  href={`/admin/employees/${e.id}/edit`}
                  className="surface block h-full overflow-hidden transition hover:shadow-hero focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
                >
                  <Portrait
                    name={e.nickname ?? e.firstName}
                    src={(e.photoKey && photoUrls.get(e.photoKey)) || null}
                    className="aspect-[4/5] w-full"
                  />
                  <div className="space-y-1 p-3 sm:p-4">
                    <p className="font-display text-base font-semibold leading-snug text-ink-1">
                      {e.nickname ?? e.firstName}
                    </p>
                    <p className="text-sm leading-snug text-ink-2">
                      {e.firstName} {e.lastName}
                    </p>
                    <p className="text-xs text-ink-3">
                      {e.branch.name}
                      {e.department?.name ? ` · ${e.department.name}` : ''}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1">
                      <StatusBadge status={STATUS_KIND[e.status] ?? 'neutral'}>
                        {STATUS_LABEL[e.status] ?? e.status}
                      </StatusBadge>
                      <span className="tabular text-xs text-ink-2">
                        {fmtMoney(e.baseSalary)}/
                        {SALARY_TYPE_TH[e.salaryType] ?? e.salaryType.toLowerCase()}
                      </span>
                    </div>
                    {showMissingScheduleBadge && missingIds.has(e.id) && (
                      <p className="text-xs font-medium text-amber-800">ไม่มีตารางงาน</p>
                    )}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )
      ) : (
        <ResponsiveTable
          columns={columns}
          rows={employees}
          rowKey={(e) => e.id}
          actions={(e) => <RowAction href={`/admin/employees/${e.id}/edit`} />}
          // Mobile is a directory of PEOPLE, not a transposed table. The default
          // stacking made the name the value of a "ชื่อ" field — right-aligned,
          // with the avatar stranded mid-card — and repeated five labels per
          // record. Here the name is the heading, the labels are gone, and the
          // whole row is the tap target, so a person costs ~68px instead of 227.
          renderMobileRow={(e) => {
            const url = e.photoKey ? photoUrls.get(e.photoKey) : undefined;
            return (
              <Link
                href={`/admin/employees/${e.id}/edit`}
                className="flex items-center gap-3 px-3 py-2.5 transition hover:bg-surface-hover"
              >
                <Avatar name={e.nickname ?? e.firstName} src={url ?? null} size="lg" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink-1">
                    {e.firstName} {e.lastName}
                    {e.nickname && <span className="font-normal text-ink-4"> ({e.nickname})</span>}
                  </p>
                  <p className="truncate text-xs text-ink-3">
                    {e.branch.name}
                    {e.department?.name ? ` · ${e.department.name}` : ''}
                  </p>
                  {showMissingScheduleBadge && missingIds.has(e.id) && (
                    <p className="text-[11px] font-medium text-amber-800">ไม่มีตารางงาน</p>
                  )}
                </div>
                {/* Salary + status stay a chip rather than coloured text:
                    STATUS_COLORS is the single source of truth for status colour
                    and its pairs are light-mode literals, so re-tinting the label
                    here would either duplicate that map or go unreadable on a
                    dark surface. A chip also survives colour-blindness. */}
                <div className="flex flex-none flex-col items-end gap-1">
                  <span className="tabular text-xs text-ink-1">
                    {fmtMoney(e.baseSalary)}
                    <span className="ml-0.5 text-[11px] text-ink-4">
                      /{SALARY_TYPE_TH[e.salaryType] ?? e.salaryType.toLowerCase()}
                    </span>
                  </span>
                  <StatusBadge status={STATUS_KIND[e.status] ?? 'neutral'}>
                    {STATUS_LABEL[e.status] ?? e.status}
                  </StatusBadge>
                </div>
              </Link>
            );
          }}
          empty={empty}
        />
      )}

      <Pagination meta={meta} makeHref={pageHref} className="mt-4" />
    </div>
  );
}
