import { attendanceDays, attendanceReport } from '@/lib/reports/queries';
import { loadReportFilterOptions } from '../_load-filter-options';
import { loadReportPeople } from '../_load-people';
import { type ReportSearchParams, resolveReportRequest } from '../_resolve-params';
import { ReportToolbar } from '../report-toolbar';
import { AttendanceView } from './view';

export default async function AttendanceReportPage({
  searchParams,
}: {
  searchParams: ReportSearchParams;
}) {
  const { permitted, period, filter, viewKey } = await resolveReportRequest(searchParams);
  const [rows, items, people, options] = await Promise.all([
    attendanceReport(period, filter, permitted),
    attendanceDays(period, filter, permitted),
    loadReportPeople(filter, permitted),
    loadReportFilterOptions(permitted),
  ]);
  return (
    <>
      <ReportToolbar report="attendance" period={period} {...options} />
      <AttendanceView key={viewKey} period={period} totals={rows} items={items} people={people} />
    </>
  );
}
