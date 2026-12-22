/**
 * Pure mappers: report query rows → ExportTable. Column labels mirror the
 * on-screen tables (src/app/(admin)/admin/reports/*). Pages and exports
 * share the query layer, so numbers can never disagree.
 */
import { formatTHB2 } from '@/lib/format';
import { formatDaysHours, type LeaveUnitConfig } from '@/lib/leave/units';
import type { ReportPeriod } from '@/lib/reports/period';
import type { AdvanceReportRow, AttendanceReportRow, LeaveReportRow } from '@/lib/reports/queries';
import { type ExportTable, generatedAtLabel, thaiPeriodLabel } from './export-table';

export function attendanceTable(rows: AttendanceReportRow[], period: ReportPeriod): ExportTable {
  const totals = rows.reduce(
    (a, r) => ({
      lateMinutes: a.lateMinutes + r.lateMinutes,
      earlyMinutes: a.earlyMinutes + r.earlyMinutes,
      absentDays: a.absentDays + r.absentDays,
      otMinutes: a.otMinutes + r.otMinutes,
    }),
    { lateMinutes: 0, earlyMinutes: 0, absentDays: 0, otMinutes: 0 },
  );
  return {
    title: 'รายงานการมาทำงาน',
    periodLabel: thaiPeriodLabel(period),
    generatedAt: generatedAtLabel(),
    columns: [
      { key: 'name', label: 'พนักงาน' },
      { key: 'lateCount', label: 'มาสาย (ครั้ง)', align: 'right', format: 'int' },
      { key: 'lateMinutes', label: 'สาย (นาที)', align: 'right', format: 'int' },
      { key: 'earlyCount', label: 'ออกก่อน (ครั้ง)', align: 'right', format: 'int' },
      { key: 'earlyMinutes', label: 'ออกก่อน (นาที)', align: 'right', format: 'int' },
      { key: 'absentDays', label: 'ขาดงาน (วัน)', align: 'right', format: 'int' },
      { key: 'otMinutes', label: 'OT (นาที)', align: 'right', format: 'int' },
    ],
    rows: rows.map((r) => ({
      name: r.name,
      lateCount: r.lateCount,
      lateMinutes: r.lateMinutes,
      earlyCount: r.earlyCount,
      earlyMinutes: r.earlyMinutes,
      absentDays: r.absentDays,
      otMinutes: r.otMinutes,
    })),
    totals: { name: `รวม ${rows.length} คน`, ...totals },
  };
}

export function advanceTable(rows: AdvanceReportRow[], period: ReportPeriod): ExportTable {
  const totals = rows.reduce(
    (a, r) => ({
      approvedInPeriod: a.approvedInPeriod + r.approvedInPeriod,
      outstandingNow: a.outstandingNow + r.outstandingNow,
    }),
    { approvedInPeriod: 0, outstandingNow: 0 },
  );
  return {
    title: 'รายงานการเบิกเงิน',
    periodLabel: thaiPeriodLabel(period),
    generatedAt: generatedAtLabel(),
    columns: [
      { key: 'name', label: 'พนักงาน' },
      { key: 'approvedInPeriod', label: 'เบิกอนุมัติในช่วง', align: 'right', format: 'thb' },
      { key: 'outstandingNow', label: 'ค้างหัก', align: 'right', format: 'thb' },
      { key: 'availableNow', label: 'วงเงินคงเหลือ', align: 'right', format: 'thb' },
    ],
    rows: rows.map((r) => ({
      name: r.name,
      approvedInPeriod: r.approvedInPeriod,
      outstandingNow: r.outstandingNow,
      availableNow: r.availableNow == null ? '—' : r.availableNow,
    })),
    totals: { name: `รวม ${rows.length} คน`, ...totals },
  };
}

export function leaveTable(
  rows: LeaveReportRow[],
  types: Array<{ id: string; name: string }>,
  cfg: LeaveUnitConfig,
  period: ReportPeriod,
  year: number,
): ExportTable {
  // Only once something was paid out, so the file is unchanged for everyone else.
  const paidOut = (t: { id: string }) => rows.some((r) => (r.paidOutByType[t.id] ?? 0) > 0);
  const columns = [
    { key: 'name', label: 'พนักงาน' },
    ...types.flatMap((t) => [
      { key: `${t.id}:used`, label: `${t.name} — ใช้ไป`, align: 'right' as const },
      {
        key: `${t.id}:remaining`,
        label: `${t.name} — คงเหลือ (ปี ${year + 543})`,
        align: 'right' as const,
      },
      { key: `${t.id}:over`, label: `${t.name} — เกิน (หักเงิน)`, align: 'right' as const },
      // Own column, not folded into "ใช้ไป" — a settlement's minutes are
      // already subtracted out of "คงเหลือ" but never counted in "ใช้ไป";
      // redefining an existing column's meaning would silently break
      // whoever already consumes this export.
      { key: `${t.id}:penalty`, label: `${t.name} — หักเป็นค่าปรับ`, align: 'right' as const },
      ...(paidOut(t)
        ? [{ key: `${t.id}:paidOut`, label: `${t.name} — จ่ายคืนเป็นเงิน`, align: 'right' as const }]
        : []),
    ]),
  ];
  return {
    title: 'รายงานวันลา',
    periodLabel: thaiPeriodLabel(period),
    generatedAt: generatedAtLabel(),
    columns,
    rows: rows.map((r) => {
      const out: Record<string, string> = { name: r.name };
      for (const t of types) {
        const cell = r.byType[t.id];
        const remaining = r.remainingByType[t.id];
        const penalty = r.penaltyByType[t.id] ?? 0;
        out[`${t.id}:used`] = cell ? formatDaysHours(cell.usedMinutes, cfg) : '—';
        out[`${t.id}:remaining`] =
          remaining === undefined || remaining === null
            ? 'ไม่จำกัด'
            : remaining < 0
              ? `เกินสิทธิ ${formatDaysHours(-remaining, cfg)}` // same words as the page
              : formatDaysHours(remaining, cfg);
        out[`${t.id}:over`] =
          cell && cell.overQuotaMinutes > 0
            ? `${formatDaysHours(cell.overQuotaMinutes, cfg)} (${formatTHB2(cell.deductAmount)})`
            : '—';
        out[`${t.id}:penalty`] = penalty > 0 ? formatDaysHours(penalty, cfg) : '—';
        const paid = r.paidOutByType[t.id] ?? 0;
        out[`${t.id}:paidOut`] = paid > 0 ? formatDaysHours(paid, cfg) : '—';
      }
      return out;
    }),
    totals: undefined, // page shows no totals footer for leave — mirror it
  };
}
