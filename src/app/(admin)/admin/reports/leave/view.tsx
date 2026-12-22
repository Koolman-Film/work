'use client';

import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { formatTHB2 } from '@/lib/format';
import {
  formatDaysHours,
  type LeaveUnit,
  type LeaveUnitConfig,
  partialUnitSuffixTh,
} from '@/lib/leave/units';
import type { LeaveDayItem, LeaveReportRow } from '@/lib/reports/queries';
import {
  type ChartBucket,
  chartBuckets,
  inBucket,
  peoplePerBucket,
  rangeLabelTh,
} from '@/lib/reports/report-view';
import { cn } from '@/lib/utils';
import type { PersonView } from '../_load-people';
import { PeopleChart } from '../report-chart';
import { Chip, Chips, type ReportColumn, ReportLead, ReportTable } from '../report-table';

type LeaveRequestItem = {
  id: string;
  employeeId: string;
  typeName: string;
  startDate: string;
  endDate: string;
  minutes: number;
  overMinutes: number;
};
type Row = {
  person: PersonView;
  leave: LeaveReportRow | undefined;
  /** Minutes counted in this period, all types. */
  total: number;
  requests: LeaveRequestItem[];
  days: LeaveDayItem[];
  /** Began before the period and still running — already counted back then. */
  continuing: LeaveDayItem[];
};

export function LeaveView({
  period,
  year,
  types,
  totals,
  requests,
  days,
  people,
  cfg,
}: {
  period: { from: string; to: string };
  year: number;
  types: readonly { id: string; name: string }[];
  totals: readonly LeaveReportRow[];
  requests: readonly LeaveRequestItem[];
  days: readonly LeaveDayItem[];
  people: readonly PersonView[];
  cfg: LeaveUnitConfig;
}) {
  const q = useSearchParams().get('q') ?? '';
  const [picked, setPicked] = useState<ChartBucket | null>(null);
  const dur = (minutes: number) => formatDaysHours(minutes, cfg);
  const { step, buckets } = chartBuckets(period.from, period.to);
  const totalsBy = new Map(totals.map((t) => [t.employeeId, t]));

  const rows: Row[] = people.map((person) => {
    const leave = totalsBy.get(person.id);
    const mine = days.filter((d) => d.employeeId === person.id);
    const earlier = new Map(
      mine.filter((d) => d.startDate < period.from).map((d) => [d.requestId ?? d.date, d]),
    );
    return {
      person,
      leave,
      total: Object.values(leave?.byType ?? {}).reduce((a, c) => a + c.usedMinutes, 0),
      requests: requests.filter((r) => r.employeeId === person.id),
      days: picked ? mine.filter((d) => inBucket(picked, d.date)) : mine,
      continuing: [...earlier.values()],
    };
  });

  const took = rows.filter((r) => r.requests.length > 0 || r.total > 0);
  const total = rows.reduce((a, r) => a + r.total, 0);
  const deducted = totals.reduce(
    (a, r) => a + Object.values(r.byType).reduce((b, c) => b + c.deductAmount, 0),
    0,
  );
  const onlyContinuing = rows.filter((r) => r.continuing.length > 0 && !took.includes(r)).length;
  const sub = [
    ...types.map((t) => {
      const m = totals.reduce((a, r) => a + (r.byType[t.id]?.usedMinutes ?? 0), 0);
      return m > 0 && `${t.name} ${dur(m)}`;
    }),
    deducted > 0 && `หักเงินที่ลาเกินสิทธิ ${formatTHB2(deducted)}`,
    onlyContinuing > 0 && `อีก ${onlyContinuing} คนยังลาต่อจากช่วงก่อน`,
  ]
    .filter(Boolean)
    .join(' · ');

  const columns: ReportColumn<Row>[] = [
    {
      key: 'total',
      label: 'ลารวม',
      phone: true,
      value: (r) => r.total,
      cell: (r) =>
        r.total > 0 ? (
          <span className="font-semibold">{dur(r.total)}</span>
        ) : r.continuing.length > 0 ? (
          <span className="text-[13px] text-ink-3">ลาต่อจากช่วงก่อน</span>
        ) : (
          <span className="text-ink-4">–</span>
        ),
    },
    ...types.map(
      (t): ReportColumn<Row> => ({
        key: t.id,
        label: t.name,
        value: (r) => r.leave?.byType[t.id]?.usedMinutes ?? 0,
        cell: (r) => <TypeCell leave={r.leave} typeId={t.id} dur={dur} />,
      }),
    ),
  ];
  // Narrowed to one bar, the question is what kind of leave each person is on.
  if (picked)
    columns.splice(1, 0, {
      key: 'kind',
      label: 'ลาอะไร',
      phone: true,
      value: () => 0,
      cell: (r) =>
        [
          ...new Set(
            r.days.map(
              (d) =>
                d.leaveTypeName + partialUnitSuffixTh(d.unit as LeaveUnit, d.startTime, d.endTime),
            ),
          ),
        ].map((label) => (
          <span key={label} className="block">
            {label}
          </span>
        )),
    });

  return (
    <>
      <ReportLead sub={sub}>
        {took.length > 0 ? (
          <>
            ลา{' '}
            <span className="text-primary-700">
              {took.length} จาก {people.length} คน
            </span>{' '}
            รวม {dur(total)}
          </>
        ) : (
          'ไม่มีใครเริ่มลาในช่วงนี้'
        )}
      </ReportLead>
      {days.length > 0 && (
        <PeopleChart
          title="จำนวนคนลา"
          step={step}
          buckets={buckets}
          counts={peoplePerBucket(buckets, days)}
          selected={picked}
          onSelect={setPicked}
        />
      )}
      <ReportTable
        title={picked ? `ลา ${picked.label}` : 'รายชื่อ'}
        rows={rows}
        columns={columns}
        isActive={(r) =>
          picked ? r.days.length > 0 : r.requests.length > 0 || r.total > 0 || r.days.length > 0
        }
        narrowed={picked != null}
        q={q}
        restLabel={(x) => `อีก ${x} คน ไม่ได้ลา — กดเพื่อดูสิทธิคงเหลือ`}
        emptyLabel="ไม่มีใครลาในช่วงนี้"
        detail={(r) => (
          <div className="flex flex-col gap-3">
            {r.requests.length + r.continuing.length > 0 ? (
              <Chips>
                {r.requests.map((it) => (
                  <Chip key={it.id}>
                    {it.typeName} · {rangeLabelTh(it.startDate, it.endDate)}{' '}
                    <b className="font-semibold text-ink-1">{dur(it.minutes)}</b>
                    {it.overMinutes > 0 && (
                      <span className="font-medium text-amber-700">
                        {' '}
                        (เกิน {dur(it.overMinutes)})
                      </span>
                    )}
                  </Chip>
                ))}
                {r.continuing.map((d) => (
                  <Chip key={d.requestId ?? d.date}>
                    {d.leaveTypeName} · {rangeLabelTh(d.startDate, d.endDate)}{' '}
                    <span className="text-ink-3">(นับไว้ในช่วงที่เริ่มลาแล้ว)</span>
                  </Chip>
                ))}
              </Chips>
            ) : (
              <p className="text-[13px] text-ink-3">ไม่ได้ลาในช่วงนี้</p>
            )}
            {/* The per-type columns do not fit a phone; the same figures go here. */}
            <dl className="divide-y divide-line-soft md:hidden">
              {types.map((t) => (
                <div key={t.id} className="flex items-start justify-between gap-4 py-1.5">
                  <dt className="text-ink-2">{t.name}</dt>
                  <dd className="text-right">
                    <TypeCell leave={r.leave} typeId={t.id} dur={dur} />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      />
      <p className="mt-3 text-xs text-ink-3">
        “เหลือ” คือสิทธิคงเหลือของทั้งปี {year + 543} · การลานับรวมในช่วงที่เริ่มลา
      </p>
    </>
  );
}

function TypeCell({
  leave,
  typeId,
  dur,
}: {
  leave: LeaveReportRow | undefined;
  typeId: string;
  dur: (minutes: number) => string;
}) {
  const cell = leave?.byType[typeId];
  const used = cell?.usedMinutes ?? 0;
  const over = cell?.overQuotaMinutes ?? 0;
  const remaining = leave?.remainingByType[typeId];
  const penalty = leave?.penaltyByType[typeId] ?? 0;
  const paidOut = leave?.paidOutByType[typeId] ?? 0;
  const money = over > 0 && ` (${formatTHB2(cell?.deductAmount ?? 0)})`;
  // Usually all of the year's excess falls in this period — then say it once.
  const sameOver = remaining != null && over > 0 && over === -remaining;
  const left =
    remaining == null
      ? 'ไม่จำกัด'
      : remaining < 0
        ? `เกินสิทธิ ${dur(-remaining)}`
        : remaining === 0
          ? 'ใช้หมดแล้ว'
          : `เหลือ ${dur(remaining)}`;
  return (
    <>
      {used > 0 && <span className="block">{dur(used)}</span>}
      <span
        className={cn(
          'block text-[13px]',
          remaining != null && remaining <= 0 ? 'font-medium text-amber-700' : 'text-ink-3',
        )}
      >
        {left}
        {sameOver && money}
      </span>
      {over > 0 && !sameOver && (
        <span className="block text-[13px] font-medium text-amber-700">
          เกินในช่วงนี้ {dur(over)}
          {money}
        </span>
      )}
      {penalty > 0 && (
        <span className="block text-[13px] font-medium text-amber-700">
          หักเป็นค่าปรับ {dur(penalty)}
        </span>
      )}
      {paidOut > 0 && (
        <span className="block text-[13px] text-ink-3">จ่ายคืนเป็นเงิน {dur(paidOut)}</span>
      )}
    </>
  );
}
