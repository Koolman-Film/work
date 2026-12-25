import { describe, expect, it } from 'vitest';
import en from '../../../messages/en.json';
import km from '../../../messages/km.json';
import lo from '../../../messages/lo.json';
import my from '../../../messages/my.json';
import th from '../../../messages/th.json';
import zh from '../../../messages/zh-CN.json';
import { assemblePayslipDocument, type NormalizedPayslipInput } from './document';

const base: NormalizedPayslipInput = {
  meta: {
    employeeName: 'Somchai Jaidee',
    employeeId: 'e1',
    branch: 'HQ',
    branchEn: null,
    letterhead: { payslipNameEn: null, payslipNameNative: null, payslipLogoKey: null },
    department: 'Ops',
    payType: 'Monthly',
    month: '2026-06',
  },
  buckets: {
    incomeBase: 20000,
    incomeAllowance: 0,
    incomeAllowanceLabel: null,
    incomeOt: 0,
    incomeLeavePayout: 0,
    incomeOther: 0,
    deductSso: 750,
    deductAdvance: 0,
    deductAttendance: 0,
    deductLeave: 0,
    deductDebt: 0,
    deductOther: 0,
    netPay: 19250,
  },
  incomeAdjustments: [],
  deductAdjustments: [],
  advanceCount: 0,
  attendance: { absent: 0, late: 0 },
  leaveOverMinutesTotal: 0,
  sweptLeaves: [],
  severeLateThresholdMin: 30,
  rateInputs: {
    ssoRate: 0.05,
    ssoSalaryCap: 15000,
    salaryType: 'Monthly',
    baseSalary: 20000,
    workingDaysPerMonth: 30,
    standardDayMinutes: 420,
  },
};

describe('assemblePayslipDocument', () => {
  it('base salary + SSO only → totals and net reconcile', () => {
    const doc = assemblePayslipDocument(base);
    expect(doc.income.lines).toEqual([
      { key: 'base', labelKey: 'income.base', amount: 20000, detail: null },
    ]);
    expect(doc.income.total).toBe(20000);
    const sso = doc.deduct.lines.find((l) => l.key === 'sso');
    expect(sso?.amount).toBe(750);
    expect(sso?.detail).toEqual({ key: 'sso', vars: { pct: 5, cap: '15,000' } });
    expect(doc.deduct.total).toBe(750);
    expect(doc.net).toBe(19250);
  });

  it('itemizes income adjustments when they reconcile to incomeOther', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, incomeOther: 1500, netPay: 20750 },
      incomeAdjustments: [{ id: 'a1', reason: 'โบนัส', amount: 1500 }],
    });
    expect(doc.income.lines).toEqual([
      { key: 'base', labelKey: 'income.base', amount: 20000, detail: null },
      { key: 'a1', label: 'โบนัส', amount: 1500, detail: null },
    ]);
  });

  it('shows allowance + itemized adjustments together, income total covers all three', () => {
    // base 20000 + allowance 6000 + bonus 2000 = 28000; net after SSO 750 = 27250
    const doc = assemblePayslipDocument({
      ...base,
      buckets: {
        ...base.buckets,
        incomeAllowance: 6000,
        incomeAllowanceLabel: 'ค่าดูแลบัญชีสาขา',
        incomeOther: 2000,
        netPay: 27250,
      },
      incomeAdjustments: [{ id: 'a1', reason: 'โบนัส', amount: 2000 }],
    });
    expect(doc.income.lines).toEqual([
      { key: 'base', labelKey: 'income.base', amount: 20000, detail: null },
      { key: 'allowance', label: 'ค่าดูแลบัญชีสาขา', amount: 6000, detail: null },
      { key: 'a1', label: 'โบนัส', amount: 2000, detail: null },
    ]);
    expect(doc.income.total).toBe(28000);
    expect(doc.net).toBe(27250);
  });

  it('falls back to a single income.other line when adjustments do NOT reconcile', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, incomeOther: 1500, netPay: 20750 },
      incomeAdjustments: [{ id: 'a1', reason: 'โบนัส', amount: 1000 }], // sum 1000 != 1500
    });
    expect(doc.income.lines.some((l) => l.key === 'other' && l.amount === 1500)).toBe(true);
    expect(doc.income.lines.some((l) => l.key === 'a1')).toBe(false);
  });

  it('emits attendance + leave details from the supplied counts/minutes', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, deductAttendance: 1000, deductLeave: 200, netPay: 18050 },
      attendance: { absent: 2, late: 0 },
      leaveOverMinutesTotal: 60,
    });
    const att = doc.deduct.lines.find((l) => l.key === 'attendance');
    expect(att?.detail).toEqual({ key: 'attendance', vars: { absent: 2, late: 0 } });
    const leave = doc.deduct.lines.find((l) => l.key === 'leave');
    expect(leave?.detail?.key).toBe('leave');
    expect(leave?.detail?.vars.minutes).toBe(60);
  });

  it('itemises over-quota leave into one line per request, naming type and date', () => {
    // The complaint: a charge carried over from an earlier entitlement year
    // lands beside a leave balance that still shows days remaining, with only
    // minutes and a rate to explain it.
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, deductLeave: 750, netPay: 17500 },
      leaveOverMinutesTotal: 960,
      sweptLeaves: [
        {
          id: 'r2',
          startDate: '2026-09-20',
          endDate: '2026-09-20',
          overQuotaMinutes: 480,
          amount: 300,
          leaveType: { name: 'ลาป่วย', nameByLocale: null },
        },
        {
          id: 'r1',
          startDate: '2025-11-03',
          endDate: '2025-11-04',
          overQuotaMinutes: 480,
          amount: 450,
          leaveType: { name: 'ลากิจ', nameByLocale: null },
        },
      ],
    });
    const leave = doc.deduct.lines.filter((l) => l.key.startsWith('leave-'));
    expect(leave.map((l) => l.key)).toEqual(['leave-r1', 'leave-r2']); // oldest first
    expect(leave[0]).toMatchObject({
      labelKey: 'deduct.leaveItem',
      leaveType: { name: 'ลากิจ' },
      dates: { start: '2025-11-03', end: '2025-11-04' },
      amount: 450,
    });
    // The aggregate line is replaced, not duplicated — the total must not double.
    expect(doc.deduct.lines.some((l) => l.key === 'leave')).toBe(false);
    expect(doc.deduct.total).toBe(base.buckets.deductSso + 750);
  });

  it('keeps the per-request minutes on each line, not the month-wide total', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, deductLeave: 300, netPay: 17950 },
      leaveOverMinutesTotal: 999,
      sweptLeaves: [
        {
          id: 'r1',
          startDate: '2026-09-20',
          endDate: '2026-09-20',
          overQuotaMinutes: 480,
          amount: 300,
          leaveType: { name: 'ลากิจ', nameByLocale: null },
        },
      ],
    });
    expect(doc.deduct.lines.find((l) => l.key === 'leave-r1')?.detail?.vars.minutes).toBe(480);
  });

  it('falls back to the aggregate line when the parts do not reconcile', () => {
    // Instalment month: the cap collected ฿450 of a ฿900 request.
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, deductLeave: 450, netPay: 17800 },
      leaveOverMinutesTotal: 960,
      sweptLeaves: [
        {
          id: 'r1',
          startDate: '2026-09-20',
          endDate: '2026-09-20',
          overQuotaMinutes: 960,
          amount: 900,
          leaveType: { name: 'ลากิจ', nameByLocale: null },
        },
      ],
    });
    expect(doc.deduct.lines.some((l) => l.key.startsWith('leave-'))).toBe(false);
    const leave = doc.deduct.lines.find((l) => l.key === 'leave');
    expect(leave?.amount).toBe(450);
    expect(leave?.detail?.vars.minutes).toBe(960);
  });

  it('omits zero-amount deduction lines', () => {
    const doc = assemblePayslipDocument(base); // only SSO non-zero
    expect(doc.deduct.lines.map((l) => l.key)).toEqual(['sso']);
  });

  it('itemizes deduct adjustments when they reconcile to deductOther', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, deductOther: 500, netPay: 18750 },
      deductAdjustments: [
        { id: 'd1', reason: 'หักค่าอุปกรณ์', amount: 300 },
        { id: 'd2', reason: 'หักอื่นๆ', amount: 200 },
      ],
    });
    expect(doc.deduct.lines.some((l) => l.key === 'd1' && l.amount === 300)).toBe(true);
    expect(doc.deduct.lines.some((l) => l.key === 'd2' && l.amount === 200)).toBe(true);
    expect(doc.deduct.lines.some((l) => l.key === 'other')).toBe(false);
    const d1 = doc.deduct.lines.find((l) => l.key === 'd1');
    expect(d1).toEqual({ key: 'd1', label: 'หักค่าอุปกรณ์', amount: 300, detail: null });
  });

  it('falls back to a single deduct.other line when deduct adjustments do NOT reconcile', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, deductOther: 500, netPay: 18750 },
      deductAdjustments: [{ id: 'd1', reason: 'หักค่าอุปกรณ์', amount: 300 }], // sum 300 != 500
    });
    expect(doc.deduct.lines.some((l) => l.key === 'other' && l.amount === 500)).toBe(true);
    expect(doc.deduct.lines.some((l) => l.key === 'd1')).toBe(false);
    const other = doc.deduct.lines.find((l) => l.key === 'other');
    expect(other).toEqual({ key: 'other', labelKey: 'deduct.other', amount: 500, detail: null });
  });
});

describe('assemblePayslipDocument — settled-with-leave note', () => {
  // A settled penalty nets its money contribution to zero — sometimes taking
  // the whole `deductAttendance` bucket to zero too, which omits the
  // 'attendance' line entirely (see the "omits zero-amount deduction lines"
  // test above). Without a dedicated line, the employee sees NOTHING for a
  // fully-settled month and reads that as "no penalty happened," only to find
  // the leave days missing later. These tests assert on that dedicated line,
  // not on the whole document, so a fix that puts the text in the wrong
  // place (or omits it) is caught.

  it('names the leave type on a settled penalty line, with the money at zero', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, deductAttendance: 0, netPay: 19250 },
      attendance: { absent: 1, late: 0 },
      settledDays: { Absent: 1, LateThreeStrike: 0, SevereLate: 0 },
      settledLeaveTypeNames: {
        Absent: { name: 'ลาพักร้อน', nameByLocale: { en: 'Vacation leave' } },
      },
    });
    const line = doc.deduct.lines.find((l) => l.key === 'settledAbsent');
    expect(line).toBeDefined();
    // System-authored text goes through the translation channel (`labelKey`
    // + `vars`), never a hardcoded literal `label` — see document.ts's
    // labelKey/label split. The leave-type name travels as raw
    // name/nameByLocale data (not a pre-formatted string) because this
    // module has no locale awareness; only the renderer can localize it.
    expect(line?.label).toBeUndefined();
    expect(line?.labelKey).toBe('deduct.settledAbsent');
    expect(line?.vars).toEqual({ days: 1 });
    expect(line?.leaveType).toEqual({ name: 'ลาพักร้อน', nameByLocale: { en: 'Vacation leave' } });
    expect(line?.amount).toBe(0);
  });

  it('falls back to the canonical leave-type name when no settlement name was recorded', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, deductAttendance: 0, netPay: 19250 },
      attendance: { absent: 1, late: 0 },
      settledDays: { Absent: 1, LateThreeStrike: 0, SevereLate: 0 },
      // settledLeaveTypeNames omitted entirely.
    });
    const line = doc.deduct.lines.find((l) => l.key === 'settledAbsent');
    expect(line?.leaveType).toEqual({ name: 'วันลา', nameByLocale: null });
  });

  it('names a settled long lateness by the minutes in the setting, never "รุนแรง"', () => {
    const doc = assemblePayslipDocument({
      ...base,
      settledDays: { SevereLate: 1 },
      severeLateThresholdMin: 45,
    });
    const line = doc.deduct.lines.find((l) => l.key === 'settledSevereLate');
    expect(line?.vars).toEqual({ days: 1, minutes: 45 });
    for (const messages of [th, en, zh, lo, km, my]) {
      expect(messages.payslip.deduct.settledSevereLate).toContain('{minutes}');
    }
    expect(JSON.stringify(th)).not.toContain('รุนแรง');
  });

  it('adds no settled-penalty line when nothing was settled this month', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, deductAttendance: 1000, netPay: 18250 },
      attendance: { absent: 1, late: 0 },
      // settledDays / settledLeaveTypeNames omitted — the common case.
    });
    const settledLines = doc.deduct.lines.filter((l) => l.key.startsWith('settled'));
    expect(settledLines).toEqual([]);
    // And the ordinary attendance line is untouched — no stray note text.
    const att = doc.deduct.lines.find((l) => l.key === 'attendance');
    expect(att?.detail).toEqual({ key: 'attendance', vars: { absent: 1, late: 0 } });
  });
});

describe('assemblePayslipDocument — letterhead passthrough', () => {
  const baseInput: NormalizedPayslipInput = {
    meta: {
      employeeName: 'Test User',
      employeeId: 'EMP-1',
      branch: 'เชียงใหม่',
      branchEn: 'Chiang Mai',
      letterhead: {
        payslipNameEn: 'Acme Co., Ltd.',
        payslipNameNative: 'บริษัท แอคมี จำกัด',
        payslipLogoKey: 'admin-1/branch-logos/b1.png',
      },
      department: null,
      payType: 'Monthly',
      month: '2026-06',
    },
    buckets: {
      incomeBase: 10000,
      incomeAllowance: 0,
      incomeAllowanceLabel: null,
      incomeOt: 0,
      incomeLeavePayout: 0,
      incomeOther: 0,
      deductSso: 0,
      deductAdvance: 0,
      deductAttendance: 0,
      deductLeave: 0,
      deductDebt: 0,
      deductOther: 0,
      netPay: 10000,
    },
    incomeAdjustments: [],
    deductAdjustments: [],
    advanceCount: 0,
    attendance: { absent: 0, late: 0 },
    leaveOverMinutesTotal: 0,
    sweptLeaves: [],
    severeLateThresholdMin: 30,
    rateInputs: {
      ssoRate: 0.05,
      ssoSalaryCap: 15000,
      salaryType: 'Monthly',
      baseSalary: 10000,
      workingDaysPerMonth: 26,
      standardDayMinutes: 480,
    },
  };

  it('passes branchEn and letterhead through to the document meta', () => {
    const doc = assemblePayslipDocument(baseInput);
    expect(doc.meta.branchEn).toBe('Chiang Mai');
    expect(doc.meta.letterhead.payslipNameEn).toBe('Acme Co., Ltd.');
    expect(doc.meta.letterhead.payslipLogoKey).toBe('admin-1/branch-logos/b1.png');
  });
});

describe('assemblePayslipDocument — OT', () => {
  it('shows approved OT as its own line, included in the income total', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, incomeOt: 562.5, netPay: base.buckets.netPay + 562.5 },
    });
    expect(doc.income.lines).toContainEqual(
      expect.objectContaining({ key: 'ot', labelKey: 'income.ot', amount: 562.5 }),
    );
    expect(doc.income.total - doc.deduct.total).toBe(doc.net);
  });

  it('shows paid-out leave as its own line, naming the type and the days', () => {
    const doc = assemblePayslipDocument({
      ...base,
      buckets: { ...base.buckets, incomeLeavePayout: 1400, netPay: base.buckets.netPay + 1400 },
      leavePayouts: [
        { leaveType: { name: 'ลาพักร้อน', nameByLocale: null }, days: 3.5, amount: 1400 },
      ],
    });
    expect(doc.income.lines).toContainEqual(
      expect.objectContaining({
        labelKey: 'income.leavePayout',
        vars: { days: 3.5 },
        leaveType: { name: 'ลาพักร้อน', nameByLocale: null },
        amount: 1400,
      }),
    );
    expect(doc.income.total - doc.deduct.total).toBe(doc.net);
  });
});
