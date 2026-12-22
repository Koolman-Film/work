import { formatThaiDate } from '@/lib/format';
import { advanceDetail, advanceReport } from '@/lib/reports/queries';
import { loadReportFilterOptions } from '../_load-filter-options';
import { loadReportPeople } from '../_load-people';
import { type ReportSearchParams, resolveReportRequest } from '../_resolve-params';
import { ReportToolbar } from '../report-toolbar';
import { AdvanceView } from './view';

export default async function AdvanceReportPage({
  searchParams,
}: {
  searchParams: ReportSearchParams;
}) {
  const { permitted, period, filter, viewKey } = await resolveReportRequest(searchParams);
  const [rows, detail, people, options] = await Promise.all([
    advanceReport(period, filter, permitted),
    advanceDetail(period, filter, permitted),
    loadReportPeople(filter, permitted),
    loadReportFilterOptions(permitted),
  ]);
  const items = Object.entries(detail).flatMap(([employeeId, list]) =>
    list.map((it) => ({
      id: it.id,
      employeeId,
      amount: it.amount,
      date: it.approvedAt ? formatThaiDate(it.approvedAt) : '—',
      isDeducted: it.isDeducted,
    })),
  );
  return (
    <>
      <ReportToolbar report="advance" period={period} {...options} />
      <AdvanceView key={viewKey} totals={rows} items={items} people={people} />
    </>
  );
}
