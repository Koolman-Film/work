import { getPermittedBranches } from '@/lib/auth/branch-scope';
import { requirePermission } from '@/lib/auth/check-permission';
import { resolveReportPeriod } from '@/lib/reports/period';
import { asUuid, loadReportCutoff } from './_load-filter-options';

export type ReportSearchParams = Promise<{
  m?: string;
  from?: string;
  to?: string;
  q?: string;
  branchId?: string;
  departmentId?: string;
}>;

/**
 * The part every report page starts with: permission, branch scope, period and
 * filters. The name search (`q`) is deliberately NOT part of the filter — the
 * page loads everyone in scope and the search narrows the list in the browser,
 * so it responds as you type. The download route still applies it.
 */
export async function resolveReportRequest(searchParams: ReportSearchParams) {
  const params = await searchParams;
  const { user } = await requirePermission('report.read');
  const permitted = await getPermittedBranches(user, 'report.read');
  const todayYmd = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  const branchId = asUuid(params.branchId);
  const departmentId = asUuid(params.departmentId);
  const period = resolveReportPeriod(params, todayYmd, await loadReportCutoff(branchId));
  return {
    permitted,
    period,
    filter: { branchId, departmentId },
    /** Remounts the view (day filter, open rows) when the data behind it changes. */
    viewKey: [period.from, period.to, branchId, departmentId].join('|'),
  };
}
