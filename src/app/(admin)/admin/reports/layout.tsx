/**
 * Reports layout — permission gate (report.read) + shared PageHeader +
 * the ลงเวลา / วันลา / เบิกเงิน tab strip. Pages render their own toolbar,
 * summary, chart and list.
 */

import { PageHeader } from '@/components/ui/page-header';
import { requirePermission } from '@/lib/auth/check-permission';
import { SectionFade } from '@/lib/motion/page-fade';
import { ReportTabs } from './tabs';

export default async function ReportsLayout({ children }: { children: React.ReactNode }) {
  await requirePermission('report.read');
  return (
    <div className="mx-auto max-w-6xl p-4">
      <PageHeader title="รายงาน" />
      <ReportTabs />
      <SectionFade>{children}</SectionFade>
    </div>
  );
}
