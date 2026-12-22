'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { formatTHB, formatTHB2 } from '@/lib/format';
import type { AdvanceReportRow } from '@/lib/reports/queries';
import type { PersonView } from '../_load-people';
import { BranchBars } from '../report-chart';
import { Chip, Chips, Meter, type ReportColumn, ReportLead, ReportTable } from '../report-table';

type AdvanceItem = {
  id: string;
  employeeId: string;
  amount: number;
  date: string;
  isDeducted: boolean;
};
type Row = Omit<AdvanceReportRow, 'employeeId' | 'name'> & {
  person: PersonView;
  items: AdvanceItem[];
  /** Still to be deducted, but approved outside this period. */
  owedElsewhere: number;
};

/** Whole baht without ".00"; satang only when there is any. */
const baht = (x: number) => (Number.isInteger(x) ? formatTHB(x) : formatTHB2(x));

export function AdvanceView({
  totals,
  items,
  people,
}: {
  totals: readonly AdvanceReportRow[];
  items: readonly AdvanceItem[];
  people: readonly PersonView[];
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const totalsBy = new Map(totals.map((t) => [t.employeeId, t]));

  const rows: Row[] = people.map((person) => {
    const t = totalsBy.get(person.id);
    const mine = items.filter((i) => i.employeeId === person.id);
    const outstandingNow = t?.outstandingNow ?? 0;
    const owedHere = mine.filter((i) => !i.isDeducted).reduce((a, i) => a + i.amount, 0);
    return {
      person,
      approvedInPeriod: t?.approvedInPeriod ?? 0,
      outstandingNow,
      availableNow: t?.availableNow ?? null,
      items: mine,
      owedElsewhere: Math.max(0, Math.round((outstandingNow - owedHere) * 100) / 100),
    };
  });

  const approved = rows.reduce((a, r) => a + r.approvedInPeriod, 0);
  const outstanding = rows.reduce((a, r) => a + r.outstandingNow, 0);
  const elsewhere = rows.reduce((a, r) => a + r.owedElsewhere, 0);
  const max = Math.max(1, ...rows.map((r) => r.approvedInPeriod));

  const byBranch = new Map<string, { id: string; name: string; value: number }>();
  for (const r of rows) {
    if (r.approvedInPeriod === 0) continue;
    const b = byBranch.get(r.person.branchId) ?? {
      id: r.person.branchId,
      name: r.person.branch,
      value: 0,
    };
    b.value += r.approvedInPeriod;
    byBranch.set(b.id, b);
  }
  const branches = [...byBranch.values()]
    .sort((a, b) => b.value - a.value)
    .map((b) => ({ ...b, label: baht(b.value) }));

  const columns: ReportColumn<Row>[] = [
    {
      key: 'approved',
      label: 'เบิกในช่วงนี้',
      phone: true,
      value: (r) => r.approvedInPeriod,
      cell: (r) => <Meter value={r.approvedInPeriod} max={max} label={baht(r.approvedInPeriod)} />,
    },
    {
      key: 'outstanding',
      label: 'ยังไม่ได้หัก',
      phone: true,
      value: (r) => r.outstandingNow,
      cell: (r) =>
        r.outstandingNow > 0 ? baht(r.outstandingNow) : <span className="text-ink-4">–</span>,
    },
    {
      key: 'available',
      label: 'เบิกได้อีก',
      value: (r) => r.availableNow ?? -1,
      cell: (r) => <Available row={r} />,
    },
  ];

  return (
    <>
      <ReportLead
        sub={[
          items.length > 0 && `${items.length} รายการที่อนุมัติในช่วงนี้`,
          outstanding > 0
            ? `ยังไม่ได้หักรวม ${baht(outstanding)}${elsewhere > 0 ? ` (เป็นของช่วงอื่น ${baht(elsewhere)})` : ''}`
            : 'ไม่มียอดค้างหัก',
        ]
          .filter(Boolean)
          .join(' · ')}
      >
        {approved > 0 ? (
          <>
            เบิก <span className="text-primary-700">{baht(approved)}</span> จาก{' '}
            {rows.filter((r) => r.approvedInPeriod > 0).length} คน
          </>
        ) : (
          'ไม่มีใครเบิกเงินในช่วงนี้'
        )}
      </ReportLead>
      {branches.length > 1 && (
        <BranchBars
          title="ยอดเบิกตามสาขา"
          rows={branches}
          hrefFor={(id) => {
            const p = new URLSearchParams(search.toString());
            p.set('branchId', id);
            return `${pathname}?${p.toString()}`;
          }}
        />
      )}
      <ReportTable
        title="รายชื่อ"
        rows={rows}
        columns={columns}
        isActive={(r) => r.approvedInPeriod > 0 || r.outstandingNow > 0}
        narrowed={false}
        q={search.get('q') ?? ''}
        restLabel={(x) => `อีก ${x} คน ไม่ได้เบิกและไม่มียอดค้างหัก`}
        emptyLabel="ไม่มีรายการในช่วงนี้"
        detail={(r) => (
          <div className="flex flex-col gap-2">
            {r.items.length + r.owedElsewhere > 0 ? (
              <Chips>
                {r.items.map((it) => (
                  <Chip key={it.id}>
                    {it.date} <b className="font-semibold text-ink-1 tabular">{baht(it.amount)}</b>{' '}
                    {it.isDeducted ? 'หักแล้ว' : 'ยังไม่ได้หัก'}
                  </Chip>
                ))}
                {r.owedElsewhere > 0 && (
                  <Chip>
                    ค้างหักจากช่วงอื่น{' '}
                    <b className="font-semibold text-ink-1 tabular">{baht(r.owedElsewhere)}</b>
                  </Chip>
                )}
              </Chips>
            ) : (
              <p className="text-[13px] text-ink-3">ไม่ได้เบิกในช่วงนี้</p>
            )}
            <p className="text-[13px] text-ink-3 md:hidden">
              เบิกได้อีก <Available row={r} />
            </p>
          </div>
        )}
      />
      <p className="mt-3 text-xs text-ink-3">
        “ยังไม่ได้หัก” และ “เบิกได้อีก” เป็นยอด ณ ตอนนี้ ไม่ใช่เฉพาะช่วงที่เลือก
      </p>
    </>
  );
}

function Available({ row }: { row: Row }) {
  if (row.availableNow == null) return <span className="text-ink-4">–</span>;
  if (row.availableNow <= 0 && row.outstandingNow > 0)
    return <span className="font-medium text-amber-700">เต็มวงเงิน</span>;
  return <>{baht(row.availableNow)}</>;
}
