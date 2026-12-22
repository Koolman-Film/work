'use client';

import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import type { AttendanceDayItem, AttendanceReportRow } from '@/lib/reports/queries';
import {
  type ChartBucket,
  chartBuckets,
  dayLabelTh,
  inBucket,
  peoplePerBucket,
} from '@/lib/reports/report-view';
import type { PersonView } from '../_load-people';
import { PeopleChart } from '../report-chart';
import { Chip, Chips, Meter, type ReportColumn, ReportLead, ReportTable } from '../report-table';

type Totals = Omit<AttendanceReportRow, 'employeeId' | 'name'>;
type Row = Totals & { person: PersonView; items: AttendanceDayItem[]; worst: number };

const n = (x: number) => x.toLocaleString('th-TH');
const sum = (xs: readonly Totals[], k: keyof Totals) => xs.reduce((a, r) => a + r[k], 0);

/** The same totals as `attendanceReport`, over a hand-picked set of entries —
 *  used only while a chart bar narrows the list. */
function totalsOf(items: readonly AttendanceDayItem[]): Totals {
  const of = (kind: AttendanceDayItem['kind']) => items.filter((i) => i.kind === kind);
  const minutes = (kind: AttendanceDayItem['kind']) => of(kind).reduce((a, i) => a + i.minutes, 0);
  return {
    lateCount: of('Late').length,
    lateMinutes: minutes('Late'),
    earlyCount: of('EarlyLeave').length,
    earlyMinutes: minutes('EarlyLeave'),
    absentDays: of('Absent').length,
    otMinutes: minutes('OT'),
  };
}

const KIND_TH = { Late: 'สาย', EarlyLeave: 'ออกก่อน', Absent: 'ขาดงาน', OT: 'OT' } as const;

export function AttendanceView({
  period,
  totals,
  items,
  people,
}: {
  period: { from: string; to: string };
  totals: readonly AttendanceReportRow[];
  items: readonly AttendanceDayItem[];
  people: readonly PersonView[];
}) {
  const q = useSearchParams().get('q') ?? '';
  const [picked, setPicked] = useState<ChartBucket | null>(null);

  const late = items.filter((i) => i.kind === 'Late');
  const { step, buckets } = chartBuckets(period.from, period.to);
  const totalsBy = new Map(totals.map((t) => [t.employeeId, t]));
  const lateCount = sum(totals, 'lateCount');
  const absent = sum(totals, 'absentDays');
  const early = sum(totals, 'earlyCount');
  const ot = sum(totals, 'otMinutes');

  const rows: Row[] = people.map((person) => {
    const mine = items.filter(
      (i) => i.employeeId === person.id && (!picked || inBucket(picked, i.date)),
    );
    const t = picked ? undefined : totalsBy.get(person.id);
    return {
      ...(t ?? totalsOf(mine)),
      person,
      items: mine,
      worst: Math.max(0, ...mine.filter((i) => i.kind === 'Late').map((i) => i.minutes)),
    };
  });
  const maxMinutes = Math.max(...rows.map((r) => r.lateMinutes), 1);

  const has = [
    absent > 0 && `ขาดงาน ${n(absent)} วัน`,
    early > 0 && `ออกก่อนเวลา ${n(early)} ครั้ง ${n(sum(totals, 'earlyMinutes'))} นาที`,
    ot > 0 && `OT ที่อนุมัติแล้ว ${n(ot)} นาที`,
  ].filter(Boolean);
  const none = [
    absent === 0 && 'ขาดงาน',
    early === 0 && 'ออกก่อนเวลา',
    ot === 0 && 'OT ที่อนุมัติแล้ว',
  ].filter(Boolean);
  const sub = [...has, none.length > 0 && `ไม่มี${none.join(' · ไม่มี')}`].filter(Boolean).join(' · ');

  // Absence, leaving early and OT only take up a column when there is any.
  const columns: ReportColumn<Row>[] = [
    {
      key: 'lateMinutes',
      label: 'สายรวม',
      phone: true,
      value: (r) => r.lateMinutes,
      cell: (r) => (
        <Meter value={r.lateMinutes} max={maxMinutes} label={`${n(r.lateMinutes)} นาที`} />
      ),
    },
    {
      key: 'lateCount',
      label: 'มาสาย',
      phone: true,
      value: (r) => r.lateCount,
      cell: (r) => <Amount value={r.lateCount} unit="ครั้ง" />,
    },
    {
      key: 'worst',
      label: 'สายที่สุด',
      value: (r) => r.worst,
      cell: (r) => <Amount value={r.worst} unit="นาที" />,
    },
  ];
  if (absent > 0)
    columns.push({
      key: 'absentDays',
      label: 'ขาดงาน',
      value: (r) => r.absentDays,
      cell: (r) => <Amount value={r.absentDays} unit="วัน" />,
    });
  if (early > 0)
    columns.push({
      key: 'earlyMinutes',
      label: 'ออกก่อนเวลา',
      value: (r) => r.earlyMinutes,
      cell: (r) =>
        r.earlyCount > 0 ? (
          <>
            {n(r.earlyMinutes)} นาที
            <span className="block text-[13px] text-ink-3">{n(r.earlyCount)} ครั้ง</span>
          </>
        ) : (
          <Amount value={0} unit="" />
        ),
    });
  if (ot > 0)
    columns.push({
      key: 'otMinutes',
      label: 'OT',
      value: (r) => r.otMinutes,
      cell: (r) => <Amount value={r.otMinutes} unit="นาที" />,
    });

  return (
    <>
      <ReportLead sub={sub}>
        {lateCount > 0 ? (
          <>
            มาสาย{' '}
            <span className="text-primary-700">
              {n(totals.filter((t) => t.lateCount > 0).length)} จาก {n(people.length)} คน
            </span>{' '}
            รวม {n(lateCount)} ครั้ง {n(sum(totals, 'lateMinutes'))} นาที
          </>
        ) : (
          'ไม่มีใครมาสายในช่วงนี้'
        )}
      </ReportLead>
      {late.length > 0 && (
        <PeopleChart
          title="จำนวนคนมาสาย"
          step={step}
          buckets={buckets}
          counts={peoplePerBucket(buckets, late)}
          selected={picked}
          onSelect={setPicked}
        />
      )}
      <ReportTable
        title={picked ? `มาสาย ${picked.label}` : 'รายชื่อ'}
        rows={rows}
        columns={columns}
        // A bar counts people who were late, so the narrowed list shows exactly them.
        isActive={(r) =>
          r.lateCount > 0 || (!picked && (r.earlyCount > 0 || r.absentDays > 0 || r.otMinutes > 0))
        }
        narrowed={picked != null}
        q={q}
        restLabel={(x) => `อีก ${n(x)} คน ไม่มีมาสาย ขาดงาน ออกก่อนเวลา หรือ OT`}
        emptyLabel="ไม่มีรายการในช่วงนี้"
        detail={(r) =>
          r.items.length === 0 ? (
            <p className="text-[13px] text-ink-3">ไม่มีรายการในช่วงนี้</p>
          ) : (
            <Chips>
              {r.items.map((i) => (
                <Chip key={i.id}>
                  {dayLabelTh(i.date)} · {KIND_TH[i.kind]}
                  {i.kind !== 'Absent' && (
                    <>
                      {' '}
                      <b className="font-semibold text-ink-1 tabular">{n(i.minutes)} นาที</b>
                    </>
                  )}
                </Chip>
              ))}
            </Chips>
          )
        }
      />
    </>
  );
}

function Amount({ value, unit }: { value: number; unit: string }) {
  if (value === 0) return <span className="text-ink-4">–</span>;
  return (
    <>
      {n(value)} {unit}
    </>
  );
}
