import { getLeaveConfig } from '@/lib/leave/leave-config';
import { leaveDays, leaveDetail, leaveReport } from '@/lib/reports/queries';
import { loadReportFilterOptions } from '../_load-filter-options';
import { loadReportPeople } from '../_load-people';
import { type ReportSearchParams, resolveReportRequest } from '../_resolve-params';
import { ReportToolbar } from '../report-toolbar';
import { LeaveView } from './view';

export default async function LeaveReportPage({
  searchParams,
}: {
  searchParams: ReportSearchParams;
}) {
  const { permitted, period, filter, viewKey } = await resolveReportRequest(searchParams);
  const year = Number((period.month ?? period.from).slice(0, 4));
  const [{ types, rows }, detail, days, people, cfg, options] = await Promise.all([
    leaveReport(period, filter, year, permitted),
    leaveDetail(period, filter, permitted),
    leaveDays(period, filter, permitted),
    loadReportPeople(filter, permitted),
    getLeaveConfig(),
    loadReportFilterOptions(permitted),
  ]);
  const requests = Object.entries(detail).flatMap(([employeeId, items]) =>
    items.map((it) => ({
      id: it.id,
      employeeId,
      typeName: it.leaveTypeName,
      startDate: it.startDate.toISOString().slice(0, 10),
      endDate: it.endDate.toISOString().slice(0, 10),
      minutes: it.chargedMinutes,
      overMinutes: it.overQuotaMinutes,
    })),
  );
  return (
    <>
      <ReportToolbar report="leave" period={period} {...options} />
      <LeaveView
        key={viewKey}
        period={period}
        year={year}
        types={types}
        totals={rows}
        requests={requests}
        days={days}
        people={people}
        cfg={cfg}
      />
    </>
  );
}
