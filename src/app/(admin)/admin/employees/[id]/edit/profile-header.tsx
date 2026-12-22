import Link from 'next/link';
import type { ReactNode } from 'react';
import { StatusBadge, type StatusKey } from '@/components/ui/status-badge';
import { formatTenureThai, tenureBreakdown } from '@/lib/employee/tenure';
import { PhotoField } from '../../photo-field';

const STATUS: Record<string, { label: string; kind: StatusKey }> = {
  Probation: { label: 'ทดลองงาน', kind: 'probation' },
  Active: { label: 'ปกติ', kind: 'active' },
  Archived: { label: 'พ้นสภาพ', kind: 'archived' },
};

/**
 * Who this page is about: a photo big enough to recognise, then name, status
 * and where they work. The photo is edited here rather than in the form below,
 * so the page shows it once; it still saves with the form (`formId`).
 */
export function ProfileHeader({
  employee,
  photoUrl,
  formId,
  todayYmd,
  lineStatus,
}: {
  employee: {
    id: string;
    name: string;
    nickname: string | null;
    status: string;
    photoKey: string | null;
    hiredYmd: string;
    branch: string;
    department: string | null;
    schedule: string | null;
  };
  photoUrl: string | null;
  formId: string;
  todayYmd: string;
  lineStatus: ReactNode;
}) {
  const status = STATUS[employee.status] ?? {
    label: employee.status,
    kind: 'neutral' as StatusKey,
  };
  const tenure = tenureBreakdown(employee.hiredYmd, todayYmd);
  const facts = [
    { label: 'สาขาหลัก', value: employee.branch },
    { label: 'แผนก', value: employee.department ?? '—' },
    { label: 'อายุงาน', value: tenure ? formatTenureThai(tenure) : 'ยังไม่เริ่มงาน' },
    { label: 'ตารางงาน', value: employee.schedule ?? 'ไม่ระบุ (จันทร์–เสาร์)' },
  ];

  return (
    <section className="surface flex flex-col gap-5 p-5 sm:flex-row sm:gap-7 sm:p-6">
      <PhotoField
        employeeId={employee.id}
        name={employee.nickname ?? employee.name}
        initialKey={employee.photoKey}
        initialUrl={photoUrl}
        formId={formId}
      />
      <div className="min-w-0 flex-1">
        <nav className="mb-2 flex items-center gap-1.5 text-xs text-ink-3" aria-label="breadcrumb">
          <span className="font-display">Workspace</span>
          <span className="text-ink-4">›</span>
          <Link href="/admin/employees" className="font-medium text-ink-2 hover:text-primary-700">
            พนักงาน
          </Link>
        </nav>
        <h1 className="h-page text-2xl text-ink-1 sm:text-3xl">
          {employee.name}
          {employee.nickname && (
            <span className="ml-2 font-normal text-ink-3">({employee.nickname})</span>
          )}
        </h1>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <StatusBadge status={status.kind} className="px-3 py-1">
            {status.label}
          </StatusBadge>
          {lineStatus}
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 xl:grid-cols-4">
          {facts.map((f) => (
            <div key={f.label} className="min-w-0">
              <dt className="text-xs text-ink-3">{f.label}</dt>
              <dd className="mt-0.5 text-sm font-medium text-ink-1">{f.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
