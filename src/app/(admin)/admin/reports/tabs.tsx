'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/admin/reports/attendance', label: 'ลงเวลา' },
  { href: '/admin/reports/leave', label: 'วันลา' },
  { href: '/admin/reports/advance', label: 'เบิกเงิน' },
];

/** Tab strip for the three reports. The month and filters ride along, so
 *  switching tabs keeps looking at the same people over the same days. */
export function ReportTabs() {
  const pathname = usePathname();
  const qs = useSearchParams().toString();
  return (
    <nav aria-label="รายงาน" className="mb-4 flex gap-6 border-b border-line">
      {TABS.map((t) => {
        const active = pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={qs ? `${t.href}?${qs}` : t.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 px-0.5 py-2.5 text-[15px] transition',
              active
                ? 'border-primary-500 font-semibold text-primary-700'
                : 'border-transparent font-medium text-ink-3 hover:border-line-strong hover:text-ink-1',
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
