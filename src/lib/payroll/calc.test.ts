/**
 * Fixture tests for the pure payroll calc (Phase 2 W6).
 *
 * Goal: 15 distinct cases per the build-plan spec. This file ships the
 * first 8 — the core algebra and the most common shapes Koolman's
 * customer needs. The remaining 7 (mid-month start/end, holiday on
 * weekend, OT crossing midnight, etc.) come as Phase 2 progresses and
 * those features actually land in calc.ts.
 *
 * Reading the assertions:
 *   - `.toString()` is used to compare Decimals to literal numbers
 *     (avoids any floating-point surprise + makes the expected value
 *     visible in test output).
 *   - Cases are numbered to match the build-plan checklist; new ones
 *     should preserve numbering for cross-reference in commit messages.
 */

import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  type AttendanceForPayroll,
  type CalcInput,
  calcPayroll,
  computeLatePenalty,
  type LatePolicyConfig,
  PayrollCalcError,
} from './calc';

/**
 * Default Thai-labor-law config matching what seed.ts will install
 * in the PayrollConfig table. Tests can spread + override for edge cases.
 */
const DEFAULT_CONFIG = {
  ssoRate: '0.05',
  ssoSalaryCap: '15000',
  ssoAmountCap: '750',
  // Existing cases predate withholding tax and must keep asserting the
  // same numbers, so the switch is off for all of them. Tax has its own file.
  whtEnabled: false,
  absentDeductionPerDay: '500',
  lateDeduction: '100',
  earlyLeaveDeduction: '100',
};

function baseInput(overrides: Partial<CalcInput> = {}): CalcInput {
  return {
    employee: {
      id: 'emp-1',
      salaryType: 'Monthly',
      baseSalary: '30000',
      hasSso: true,
      taxBorneByEmployer: false,
      allowanceAmount: 0,
    },
    attendances: [],
    advances: [],
    recurringDeductions: [],
    config: DEFAULT_CONFIG,
    month: '2026-05',
    ...overrides,
  };
}

describe('calcPayroll — V1 fixtures', () => {
  // CASE 1: clean full month with no events.
  // Salary 30k → SSO = min(30k*0.05, 750) = min(1500, 750) = 750.
  // Net = 30000 - 750 = 29250.
  it('CASE 1 — clean full month, no events', () => {
    const out = calcPayroll(baseInput());
    expect(out.incomeBase.toString()).toBe('30000');
    expect(out.incomeOther.toString()).toBe('0');
    expect(out.deductSso.toString()).toBe('750');
    expect(out.deductAttendance.toString()).toBe('0');
    expect(out.deductAdvance.toString()).toBe('0');
    expect(out.deductDebt.toString()).toBe('0');
    expect(out.netPay.toString()).toBe('29250');
    expect(out.breakdown).toEqual(
      expect.objectContaining({ absentCount: 0, lateCount: 0, earlyLeaveCount: 0 }),
    );
  });

  // CASE 2: SSO cap-by-rate (low salary).
  // Salary 10k → rate × cappedBase = 0.05 × 10000 = 500 (< 750 amount cap).
  // SSO = 500.
  it('CASE 2 — SSO cap applies via rate when base < 15K', () => {
    const out = calcPayroll(
      baseInput({
        employee: {
          id: 'e',
          salaryType: 'Monthly',
          baseSalary: '10000',
          hasSso: true,
          taxBorneByEmployer: false,
          allowanceAmount: 0,
        },
      }),
    );
    expect(out.deductSso.toString()).toBe('500');
    expect(out.netPay.toString()).toBe('9500');
  });

  // CASE 3: SSO cap-by-amount (high salary).
  // Salary 50k → cappedBase = 15000, rate × cappedBase = 750. Amount cap
  // also 750 → SSO = 750.
  it('CASE 3 — SSO cap applies via amount when base > 15K', () => {
    const out = calcPayroll(
      baseInput({
        employee: {
          id: 'e',
          salaryType: 'Monthly',
          baseSalary: '50000',
          hasSso: true,
          taxBorneByEmployer: false,
          allowanceAmount: 0,
        },
      }),
    );
    expect(out.deductSso.toString()).toBe('750');
    expect(out.netPay.toString()).toBe('49250');
  });

  // CASE 4: 3 absent days.
  // Day rate = baseSalary/30 = 30000/30 = 1000. Deduct = 3 × 1000 = 3000.
  // Net = 30000 - 750 - 3000 = 26250.
  it('CASE 4 — three absent days', () => {
    const att: AttendanceForPayroll[] = [
      { date: '2026-05-04', type: 'Absent' },
      { date: '2026-05-08', type: 'Absent' },
      { date: '2026-05-15', type: 'Absent' },
    ];
    const out = calcPayroll(baseInput({ attendances: att }));
    expect(out.deductAttendance.toString()).toBe('3000');
    expect(out.breakdown.absentCount).toBe(3);
    expect(out.netPay.toString()).toBe('26250');
  });

  // Derived absence (phase 2). Same arithmetic as CASE 4 — 30000/30 = 1000/day —
  // so the two are directly comparable: 1 keyed + 2 derived must cost exactly
  // what 3 keyed rows cost.
  it('charges derived absent days alongside keyed Absent rows', () => {
    const out = calcPayroll(
      baseInput({
        attendances: [{ date: '2026-05-04', type: 'Absent' }],
        derivedAbsentDays: 2,
      }),
    );
    expect(out.breakdown.absentCount).toBe(3);
    expect(out.breakdown.attendance.absent.derivedDays).toBe(2);
    expect(out.deductAttendance.toString()).toBe('3000');
    expect(out.netPay.toString()).toBe('26250');
  });

  it('treats a missing derivedAbsentDays as zero — the pre-feature behaviour', () => {
    // Every caller before phase 2 omitted this field. Omitting it must be
    // byte-identical to the old behaviour, or the deploy changes pay on its own.
    const out = calcPayroll(baseInput({ attendances: [] }));
    expect(out.breakdown.absentCount).toBe(0);
    expect(out.breakdown.attendance.absent.derivedDays).toBe(0);
    expect(out.deductAttendance.toString()).toBe('0');
  });

  it('ignores a negative or fractional derivedAbsentDays rather than trusting it', () => {
    // Whole days by construction upstream; this is defence in depth so a bad
    // caller can never produce a fractional charge or a negative one that would
    // pay somebody.
    expect(calcPayroll(baseInput({ derivedAbsentDays: -5 })).breakdown.absentCount).toBe(0);
    expect(calcPayroll(baseInput({ derivedAbsentDays: 2.7 })).breakdown.absentCount).toBe(2);
  });

  // CASE 5: mix of late + early-leave.
  // 5 lates × 100 + 2 early × 100 = 700.
  it('CASE 5 — mixed late + early-leave rows', () => {
    const att: AttendanceForPayroll[] = [
      ...Array.from(
        { length: 5 },
        (_, i): AttendanceForPayroll => ({
          date: `2026-05-${String(i + 1).padStart(2, '0')}`,
          type: 'Late',
          durationMinutes: 30,
        }),
      ),
      ...Array.from(
        { length: 2 },
        (_, i): AttendanceForPayroll => ({
          date: `2026-05-${String(i + 20).padStart(2, '0')}`,
          type: 'EarlyLeave',
          durationMinutes: 45,
        }),
      ),
    ];
    const out = calcPayroll(baseInput({ attendances: att }));
    expect(out.deductAttendance.toString()).toBe('700');
    expect(out.breakdown).toEqual(
      expect.objectContaining({ absentCount: 0, lateCount: 5, earlyLeaveCount: 2 }),
    );
    expect(out.netPay.toString()).toBe('28550');
  });

  // CASE 6: cash advance offsets the paycheck.
  // 2 advances: 5000 + 3000 = 8000.
  // Net = 30000 - 750 - 8000 = 21250.
  it('CASE 6 — cash advance deduction', () => {
    const out = calcPayroll(
      baseInput({
        advances: [{ amount: '5000' }, { amount: '3000' }],
      }),
    );
    expect(out.deductAdvance.toString()).toBe('8000');
    expect(out.netPay.toString()).toBe('21250');
  });

  // CASE 7: recurring debt (e.g., installment for company laptop).
  // 1500 + 800 = 2300.
  it('CASE 7 — recurring debt deduction', () => {
    const out = calcPayroll(
      baseInput({
        recurringDeductions: [{ monthlyAmount: '1500' }, { monthlyAmount: '800' }],
      }),
    );
    expect(out.deductDebt.toString()).toBe('2300');
    expect(out.netPay.toString()).toBe('26950');
  });

  // CASE 8: combined attendance + advance + debt, the worst case.
  // Day rate = 30000/30 = 1000. 30000 - 750(sso) - (2*1000+1*100=2100 att)
  // - 4000(adv) - 1500(debt) = 21650.
  it('CASE 8 — combined deductions across all buckets', () => {
    const out = calcPayroll(
      baseInput({
        attendances: [
          { date: '2026-05-05', type: 'Absent' },
          { date: '2026-05-10', type: 'Absent' },
          { date: '2026-05-22', type: 'Late' },
        ],
        advances: [{ amount: '4000' }],
        recurringDeductions: [{ monthlyAmount: '1500' }],
      }),
    );
    expect(out.deductSso.toString()).toBe('750');
    expect(out.deductAttendance.toString()).toBe('2100'); // 2*1000 + 1*100
    expect(out.deductAdvance.toString()).toBe('4000');
    expect(out.deductDebt.toString()).toBe('1500');
    expect(out.netPay.toString()).toBe('21650');
  });

  // Type-system guard: Daily/Hourly throw early.
  it('throws PayrollCalcError on Daily salary type', () => {
    expect(() =>
      calcPayroll(
        baseInput({
          employee: {
            id: 'e',
            salaryType: 'Daily',
            baseSalary: '500',
            hasSso: true,
            taxBorneByEmployer: false,
            allowanceAmount: 0,
          },
        }),
      ),
    ).toThrow(PayrollCalcError);
  });

  it('throws PayrollCalcError on Hourly salary type', () => {
    expect(() =>
      calcPayroll(
        baseInput({
          employee: {
            id: 'e',
            salaryType: 'Hourly',
            baseSalary: '100',
            hasSso: true,
            taxBorneByEmployer: false,
            allowanceAmount: 0,
          },
        }),
      ),
    ).toThrow(PayrollCalcError);
  });

  // CASE 9: leave deductions (over-quota leave) are summed into deductLeave
  // and subtracted from netPay.
  // 500.00 + 250 = 750.00 deducted.
  it('CASE 9 — sums leaveDeductions into deductLeave and subtracts from net', () => {
    const baseline = calcPayroll(baseInput());
    const withLeave = calcPayroll(
      baseInput({
        leaveDeductions: [{ amount: '500.00' }, { amount: 250 }],
      }),
    );
    expect(withLeave.deductLeave.toFixed(2)).toBe('750.00');
    // netPay must be exactly 750 less than the baseline (no-leave) draft
    expect(withLeave.netPay.toFixed(2)).toBe(baseline.netPay.minus(new Decimal('750')).toFixed(2));
  });

  // CASE 10: backward compat — omitting leaveDeductions keeps deductLeave=0
  // and netPay identical to the pre-feature baseline.
  it('CASE 10 — omitted leaveDeductions defaults to 0, netPay unchanged', () => {
    const baseline = calcPayroll(baseInput());
    expect(baseline.deductLeave.toFixed(2)).toBe('0.00');
    // Confirm netPay is still the same as CASE 1
    expect(baseline.netPay.toString()).toBe('29250');
  });

  // CASE 11: Income adjustments (เงินเพิ่ม) sum into incomeOther and net.
  // 2000 + 500.50 = 2500.50 extra income.
  // Net = 30000 + 2500.50 - 750 = 31750.50.
  it('CASE 11 — Income adjustments fill incomeOther and add to net', () => {
    const out = calcPayroll(
      baseInput({
        adjustments: [
          { kind: 'Income', amount: '2000' },
          { kind: 'Income', amount: '500.50' },
        ],
      }),
    );
    expect(out.incomeOther.toFixed(2)).toBe('2500.50');
    expect(out.deductOther.toFixed(2)).toBe('0.00');
    expect(out.netPay.toFixed(2)).toBe('31750.50');
  });

  // CASE 12: Deduction adjustments (เงินลด) fill deductOther and subtract.
  // 300 + 199.25 = 499.25.
  // Net = 30000 - 750 - 499.25 = 28750.75.
  it('CASE 12 — Deduction adjustments fill deductOther and subtract from net', () => {
    const out = calcPayroll(
      baseInput({
        adjustments: [
          { kind: 'Deduction', amount: '300' },
          { kind: 'Deduction', amount: '199.25' },
        ],
      }),
    );
    expect(out.incomeOther.toFixed(2)).toBe('0.00');
    expect(out.deductOther.toFixed(2)).toBe('499.25');
    expect(out.netPay.toFixed(2)).toBe('28750.75');
  });

  // CASE 13: mixed Income + Deduction adjustments route to separate buckets.
  it('CASE 13 — mixed adjustments route to incomeOther vs deductOther', () => {
    const out = calcPayroll(
      baseInput({
        adjustments: [
          { kind: 'Income', amount: '1000' },
          { kind: 'Deduction', amount: '400' },
        ],
      }),
    );
    expect(out.incomeOther.toString()).toBe('1000');
    expect(out.deductOther.toString()).toBe('400');
    // 30000 + 1000 - 750 - 400 = 29850
    expect(out.netPay.toString()).toBe('29850');
  });

  // CASE 14: hasSso=false skips the SSO deduction entirely.
  it('CASE 14 — hasSso=false zeroes deductSso', () => {
    const out = calcPayroll(
      baseInput({
        employee: {
          id: 'e',
          salaryType: 'Monthly',
          baseSalary: '30000',
          hasSso: false,
          taxBorneByEmployer: false,
          allowanceAmount: 0,
        },
      }),
    );
    expect(out.deductSso.toString()).toBe('0');
    expect(out.netPay.toString()).toBe('30000');
  });

  // Decimal-precision sanity — make sure 0.05 × 15000 doesn't drift to
  // 749.9999999... due to floating-point bugs. The whole point of
  // using decimal.js is this case.
  it('SSO rate × salary stays exact (no IEEE-754 drift)', () => {
    const out = calcPayroll(
      baseInput({
        employee: {
          id: 'e',
          salaryType: 'Monthly',
          baseSalary: '15000',
          hasSso: true,
          taxBorneByEmployer: false,
          allowanceAmount: 0,
        },
      }),
    );
    // 0.05 × 15000 = 750.00 exactly
    expect(out.deductSso.toString()).toBe('750');
    expect(out.deductSso.equals(new Decimal('750'))).toBe(true);
  });
});

describe('computeLatePenalty (C9)', () => {
  const ON: LatePolicyConfig = {
    threeStrikeEnabled: true,
    threeStrikeCount: 3,
    severeEnabled: true,
    severeThresholdMin: 30,
  };
  const late = (date: string, minutesLate: number) => ({ date, minutesLate });
  const noLeave = new Set<string>();

  it('every Nth tier-1 late = one 1-day penalty; 1–2 are free', () => {
    const r = computeLatePenalty(
      [late('2026-06-01', 10), late('2026-06-02', 12), late('2026-06-03', 5)],
      noLeave,
      ON,
    );
    expect(r.tier1Count).toBe(3);
    expect(r.threeStrikeDays).toBe(1);
    expect(r.severeDays).toBe(0);
  });

  it('two lates trigger nothing', () => {
    const r = computeLatePenalty([late('2026-06-01', 10), late('2026-06-02', 12)], noLeave, ON);
    expect(r.threeStrikeDays).toBe(0);
  });

  it('six tier-1 lates = two 1-day penalties', () => {
    const lates = Array.from({ length: 6 }, (_, i) => late(`2026-06-0${i + 1}`, 10));
    expect(computeLatePenalty(lates, noLeave, ON).threeStrikeDays).toBe(2);
  });

  it('a severe late (> threshold) on a no-leave day = one 1-day penalty', () => {
    const r = computeLatePenalty([late('2026-06-10', 45)], noLeave, ON);
    expect(r.severeCount).toBe(1);
    expect(r.tier1Count).toBe(0); // severe is not counted toward 3-strikes
    expect(r.severeDays).toBe(1);
  });

  it('a severe late on a day WITH approved leave is exempt', () => {
    const r = computeLatePenalty([late('2026-06-10', 45)], new Set(['2026-06-10']), ON);
    expect(r.severeCount).toBe(1);
    expect(r.severeDays).toBe(0); // leave that day covers it
  });

  it('exactly at the threshold is NOT severe (strictly greater)', () => {
    const r = computeLatePenalty([late('2026-06-10', 30)], noLeave, ON);
    expect(r.severeCount).toBe(0);
    expect(r.tier1Count).toBe(1);
  });

  it('severe disabled → severe lates count as ordinary tier-1', () => {
    const r = computeLatePenalty([late('2026-06-10', 45), late('2026-06-11', 50)], noLeave, {
      ...ON,
      severeEnabled: false,
    });
    expect(r.tier1Count).toBe(2);
    expect(r.severeDays).toBe(0);
  });

  it('three-strike disabled → no 3-strike penalty', () => {
    const lates = Array.from({ length: 6 }, (_, i) => late(`2026-06-0${i + 1}`, 10));
    const r = computeLatePenalty(lates, noLeave, { ...ON, threeStrikeEnabled: false });
    expect(r.threeStrikeDays).toBe(0);
    expect(r.tier1Count).toBe(6);
  });

  // ฟ้า, August 2026 (customer Canva board). Late on the 15th, 20th and 25th,
  // but the 20th had an approved 09:00–10:00 leave. Two chargeable lates, so no
  // strike — production charged her ฿400 for a third that should not count.
  it('does NOT count an ordinary late on a leave day toward the three-strike', () => {
    const lates = [late('2026-08-15', 10), late('2026-08-20', 10), late('2026-08-25', 10)];
    const r = computeLatePenalty(lates, new Set(['2026-08-20']), ON);
    expect(r.threeStrikeDays).toBe(0);
    // tier1Count still reports every ordinary late — the slip shows what happened,
    // the penalty reflects only what is chargeable.
    expect(r.tier1Count).toBe(3);
  });

  it('still strikes when three ordinary lates fall on days with no leave', () => {
    const lates = [late('2026-08-15', 10), late('2026-08-20', 10), late('2026-08-25', 10)];
    expect(computeLatePenalty(lates, noLeave, ON).threeStrikeDays).toBe(1);
  });
});

describe('calcPayroll — late penalties wired through deductAttendance (C9)', () => {
  const baseConfig = {
    ssoRate: '0.05',
    ssoSalaryCap: '15000',
    ssoAmountCap: '750',
    // Existing cases predate withholding tax and must keep asserting the
    // same numbers, so the switch is off for all of them. Tax has its own file.
    whtEnabled: false,
    absentDeductionPerDay: '500',
    lateDeduction: '100',
    earlyLeaveDeduction: '100',
  };
  const emp = {
    id: 'e1',
    salaryType: 'Monthly' as const,
    baseSalary: '20000',
    hasSso: false,
    taxBorneByEmployer: false,
    allowanceAmount: 0,
  };
  const lateRow = (date: string, m: number): AttendanceForPayroll => ({
    date,
    type: 'Late',
    durationMinutes: m,
  });

  // emp's baseSalary is 20000 → day rate = 20000/30 = 666.666...,
  // rounded to 2dp = 666.67. Not 3×100 flat, and not the old flat ฿500
  // either — it's this employee's own day rate.
  it('3 ordinary lates → one absent-day amount (own day rate), replacing the flat per-late', () => {
    const out = calcPayroll({
      employee: emp,
      attendances: [lateRow('2026-06-01', 10), lateRow('2026-06-02', 12), lateRow('2026-06-03', 8)],
      advances: [],
      recurringDeductions: [],
      config: {
        ...baseConfig,
        lateThreeStrikeEnabled: true,
        lateThreeStrikeCount: 3,
        severeLateEnabled: true,
        severeLateThresholdMin: 30,
      },
      month: '2026-06',
    });
    expect(out.deductAttendance.toString()).toBe('666.67');
  });

  it('severe late with no leave that day → one absent-day amount', () => {
    const out = calcPayroll({
      employee: emp,
      attendances: [lateRow('2026-06-10', 45)],
      advances: [],
      recurringDeductions: [],
      leaveDates: [],
      config: {
        ...baseConfig,
        lateThreeStrikeEnabled: true,
        lateThreeStrikeCount: 3,
        severeLateEnabled: true,
        severeLateThresholdMin: 30,
      },
      month: '2026-06',
    });
    // 20000/30 = 666.67 (this employee's own day rate)
    expect(out.deductAttendance.toString()).toBe('666.67');
  });

  it('falls back to the flat per-late charge when the policy fields are omitted', () => {
    const out = calcPayroll({
      employee: emp,
      attendances: [lateRow('2026-06-01', 10), lateRow('2026-06-02', 12)],
      advances: [],
      recurringDeductions: [],
      config: baseConfig, // no late-policy fields → legacy
      month: '2026-06',
    });
    expect(out.deductAttendance.toString()).toBe('200'); // 2 × ฿100 flat
  });

  // The ฟ้า case end-to-end. A zero strike-count is necessary but not
  // sufficient — what matters is that no money moves. ฿12,000 / 30 = ฿400,
  // which is exactly what production deducted from her August payslip.
  const fah = { ...emp, baseSalary: '12000' };
  const strikePolicy = {
    ...baseConfig,
    lateThreeStrikeEnabled: true,
    lateThreeStrikeCount: 3,
    severeLateEnabled: true,
    severeLateThresholdMin: 30,
  };
  const augustLates = [
    lateRow('2026-08-15', 15),
    lateRow('2026-08-20', 15),
    lateRow('2026-08-25', 15),
  ];

  it('deducts nothing when one of three lates falls on a day with approved leave', () => {
    const out = calcPayroll({
      employee: fah,
      attendances: augustLates,
      advances: [],
      recurringDeductions: [],
      leaveDates: ['2026-08-20'],
      config: strikePolicy,
      month: '2026-08',
    });
    expect(out.deductAttendance.toString()).toBe('0');
    expect(out.netPay.toString()).toBe('12000');
  });

  it('still deducts one day when all three lates are chargeable', () => {
    const out = calcPayroll({
      employee: fah,
      attendances: augustLates,
      advances: [],
      recurringDeductions: [],
      leaveDates: [],
      config: strikePolicy,
      month: '2026-08',
    });
    expect(out.deductAttendance.toString()).toBe('400'); // 12000/30
  });
});

describe('CalcBreakdown sub-amounts', () => {
  const base = {
    employee: {
      id: 'e1',
      salaryType: 'Monthly' as const,
      baseSalary: '20000',
      hasSso: true,
      taxBorneByEmployer: false,
      allowanceAmount: 0,
    },
    advances: [],
    recurringDeductions: [],
    config: DEFAULT_CONFIG,
    month: '2026-06',
  };

  it('SSO: salary above the cap binds cappedBase + amountCap', () => {
    const d = calcPayroll({ ...base, attendances: [] });
    expect(d.breakdown.sso.cappedBase.toString()).toBe('15000'); // min(20000,15000)
    expect(d.breakdown.sso.rate.toString()).toBe('0.05');
    expect(d.breakdown.sso.rawAmount.toString()).toBe('750');
    expect(d.breakdown.sso.amountCap.toString()).toBe('750');
    expect(d.breakdown.sso.applied.toString()).toBe(d.deductSso.toString());
  });

  // NOTE on the two tests below: `deductAttendance` (calc.ts) sums the
  // UN-rounded parts and rounds ONCE at the end. Each breakdown sub-amount
  // (b.absent.money, b.lateTier1.money, ...) is rounded to 2dp
  // INDEPENDENTLY, purely for display. That's deliberate, not a bug —
  // single-rounding is what makes e.g. 3 absences at ฿666.666...  total
  // exactly ฿2,000.00 instead of ฿2,000.01 (3 × ฿666.67 rounded parts). The
  // cost is that the sum of the displayed parts can be off from the
  // displayed total by up to a satang (฿0.01) — a display-only residue,
  // never a billing error, since `deductAttendance` is the only amount ever
  // charged. Do NOT "fix" this by rounding each part before summing (that
  // would reintroduce the very rounding drift single-rounding avoids).

  it('attendance sub-amounts happen to reconcile exactly when only one part is non-zero-remainder (flat lateness)', () => {
    const atts: AttendanceForPayroll[] = [
      { date: new Date('2026-06-02'), type: 'Absent', durationMinutes: null },
      { date: new Date('2026-06-03'), type: 'Late', durationMinutes: 10 },
      { date: new Date('2026-06-04'), type: 'EarlyLeave', durationMinutes: 20 },
    ];
    const d = calcPayroll({ ...base, attendances: atts });
    const b = d.breakdown.attendance;
    // base's baseSalary is 20000 → day rate = 20000/30 = 666.67 (own day rate,
    // not the old flat ฿500).
    expect(b.absent.money.toString()).toBe('666.67'); // 1 × 666.67
    expect(b.lateTier1.mode).toBe('flat');
    expect(b.lateTier1.money.toString()).toBe('100'); // 1 × 100
    expect(b.earlyLeave.money.toString()).toBe('100'); // 1 × 100
    const sum = b.absent.money
      .plus(b.lateTier1.money)
      .plus(b.lateSevere.money)
      .plus(b.earlyLeave.money);
    // Here the parts happen to match the total exactly (only one part carries
    // a fractional day-rate; the flat lates round to whole baht already) —
    // this is a special case, not the general rule. See the next test.
    expect(sum.toString()).toBe(d.deductAttendance.toString());
  });

  it('attendance sub-amounts do NOT reconcile exactly when two fractional parts round independently (absent + severe late)', () => {
    const atts: AttendanceForPayroll[] = [
      { date: new Date('2026-06-02'), type: 'Absent', durationMinutes: null },
      { date: new Date('2026-06-10'), type: 'Late', durationMinutes: 45 }, // > 30min severe threshold
    ];
    const d = calcPayroll({
      ...base,
      attendances: atts,
      config: { ...DEFAULT_CONFIG, severeLateEnabled: true, severeLateThresholdMin: 30 },
    });
    const b = d.breakdown.attendance;
    // Both the absent day and the severe-late day price at this employee's
    // own day rate: 20000/30 = 666.666... Each is rounded to 2dp on its own
    // for display, so each shows as 666.67.
    expect(b.absent.money.toString()).toBe('666.67');
    expect(b.lateSevere.money.toString()).toBe('666.67');
    const partsSum = b.absent.money
      .plus(b.lateTier1.money)
      .plus(b.lateSevere.money)
      .plus(b.earlyLeave.money);
    expect(partsSum.toString()).toBe('1333.34'); // 666.67 + 666.67, each rounded first
    // The actual charge rounds the two UN-rounded 666.666...'s together once:
    // 666.666... + 666.666... = 1333.333... → 1333.33.
    expect(d.deductAttendance.toString()).toBe('1333.33');
    // Parts and total disagree, but only by the single-satang display
    // residue that single-rounding accepts on purpose — never more.
    expect(partsSum.minus(d.deductAttendance).abs().lessThanOrEqualTo('0.01')).toBe(true);
  });

  it('threeStrike mode: 3 tier-1 lates → 1 day, remainder carries no charge', () => {
    const atts: AttendanceForPayroll[] = [1, 2, 3, 6].map((day) => ({
      date: new Date(`2026-06-0${day}`),
      type: 'Late' as const,
      durationMinutes: 5, // below severe threshold
    }));
    const d = calcPayroll({
      ...base,
      attendances: atts,
      config: { ...DEFAULT_CONFIG, lateThreeStrikeEnabled: true, lateThreeStrikeCount: 3 },
    });
    const t1 = d.breakdown.attendance.lateTier1;
    expect(t1.mode).toBe('threeStrike');
    expect(t1.count).toBe(4);
    expect(t1.threeStrikeCount).toBe(3);
    expect(t1.days).toBe(1); // floor(4/3)
    // base's baseSalary is 20000 → day rate = 20000/30 = 666.67
    expect(t1.money.toString()).toBe('666.67'); // 1 day × 666.67
  });
});

describe('calcPayroll — a day off costs a day of YOUR pay', () => {
  const absent = [{ date: '2026-05-04', type: 'Absent' as const }];

  it('two salaries, same absence, different deduction', () => {
    const low = calcPayroll(
      baseInput({
        employee: {
          id: 'e',
          salaryType: 'Monthly',
          baseSalary: '10000',
          hasSso: false,
          taxBorneByEmployer: false,
          allowanceAmount: 0,
        },
        attendances: absent,
      }),
    );
    const high = calcPayroll(
      baseInput({
        employee: {
          id: 'e',
          salaryType: 'Monthly',
          baseSalary: '60000',
          hasSso: false,
          taxBorneByEmployer: false,
          allowanceAmount: 0,
        },
        attendances: absent,
      }),
    );

    expect(low.deductAttendance.toString()).not.toBe(high.deductAttendance.toString());
    // 10000/30 = 333.33…, 60000/30 = 2000
    expect(low.deductAttendance.toDecimalPlaces(2).toString()).toBe('333.33');
    expect(high.deductAttendance.toString()).toBe('2000');
  });

  it('the slip breakdown shows the same per-day figure it charged', () => {
    const out = calcPayroll(
      baseInput({
        employee: {
          id: 'e',
          salaryType: 'Monthly',
          baseSalary: '30000',
          hasSso: false,
          taxBorneByEmployer: false,
          allowanceAmount: 0,
        },
        attendances: absent,
      }),
    );
    expect(out.breakdown.attendance.absent.perDay.toString()).toBe('1000');
  });
});

describe('penalties settled with leave', () => {
  /**
   * Local shorthand matching the task brief's `calcInputWith({ absentDays, baseSalary })`.
   * Builds on the file's existing `baseInput` fixture: turns `absentDays` into that
   * many `Absent` attendance rows, and overrides the employee's baseSalary.
   */
  function calcInputWith(opts: { absentDays: number; baseSalary: string }): CalcInput {
    return baseInput({
      employee: {
        id: 'emp-1',
        salaryType: 'Monthly',
        baseSalary: opts.baseSalary,
        hasSso: true,
        taxBorneByEmployer: false,
        allowanceAmount: 0,
      },
      attendances: Array.from(
        { length: opts.absentDays },
        (_, i): AttendanceForPayroll => ({
          date: `2026-05-${String(i + 1).padStart(2, '0')}`,
          type: 'Absent',
        }),
      ),
    });
  }

  it('charges no money for an absence settled with leave', () => {
    // Monthly ฿30,000 with workingDaysPerMonth 30 → ฿1,000/day.
    const base = calcInputWith({ absentDays: 1, baseSalary: '30000' });
    expect(calcPayroll(base).deductAttendance.toString()).toBe('1000');

    const settled = calcPayroll({
      ...base,
      penaltySettlement: { Absent: 1, LateThreeStrike: 0, SevereLate: 0 },
    });
    expect(settled.deductAttendance.toString()).toBe('0');
  });

  it('charges only the unsettled days', () => {
    const r = calcPayroll({
      ...calcInputWith({ absentDays: 3, baseSalary: '30000' }),
      penaltySettlement: { Absent: 1, LateThreeStrike: 0, SevereLate: 0 },
    });
    expect(r.deductAttendance.toString()).toBe('2000');
  });

  it('never pays the employee when the settlement outlives the penalty', () => {
    const r = calcPayroll({
      ...calcInputWith({ absentDays: 0, baseSalary: '30000' }),
      penaltySettlement: { Absent: 1, LateThreeStrike: 0, SevereLate: 0 },
    });
    expect(r.deductAttendance.toString()).toBe('0');
  });

  it('behaves exactly as before when no settlement is supplied', () => {
    const base = calcInputWith({ absentDays: 2, baseSalary: '30000' });
    expect(calcPayroll(base).deductAttendance.toString()).toBe('2000');
  });

  it('reports the settled days in the breakdown so the slip can explain itself', () => {
    const r = calcPayroll({
      ...calcInputWith({ absentDays: 1, baseSalary: '30000' }),
      penaltySettlement: { Absent: 1, LateThreeStrike: 0, SevereLate: 0 },
    });
    expect(r.breakdown.attendance.settledDays.Absent).toBe(1);
  });

  it('breakdown.attendance.absent reflects the net money, not gross', () => {
    // With 1 absence settled, the breakdown should show zero money
    // (it was settled with leave, not charged), but still report the day count.
    const r = calcPayroll({
      ...calcInputWith({ absentDays: 1, baseSalary: '30000' }),
      penaltySettlement: { Absent: 1, LateThreeStrike: 0, SevereLate: 0 },
    });
    expect(r.breakdown.attendance.absent.money.toString()).toBe('0');
    expect(r.breakdown.attendance.absent.count).toBe(1);
  });
});

describe('calcPayroll — config.workingDaysPerMonth threads through to the absence day rate', () => {
  const absent = [{ date: '2026-05-04', type: 'Absent' as const }];

  it('config.workingDaysPerMonth changes the absence deduction (not just leave/OT)', () => {
    const emp = {
      id: 'e',
      salaryType: 'Monthly' as const,
      baseSalary: '20000',
      hasSso: false,
      taxBorneByEmployer: false,
      allowanceAmount: 0,
    };
    const defaultDivisor = calcPayroll(
      baseInput({ employee: emp, attendances: absent }), // DEFAULT_CONFIG has no workingDaysPerMonth → falls back to 30
    );
    const configuredDivisor = calcPayroll(
      baseInput({
        employee: emp,
        attendances: absent,
        config: { ...DEFAULT_CONFIG, workingDaysPerMonth: 26 },
      }),
    );
    // 20000/30 = 666.67 vs 20000/26 = 769.23 — same lost day, ฿102.56 apart,
    // matching leave/over-quota.ts's answer for the same setting change.
    expect(defaultDivisor.deductAttendance.toString()).toBe('666.67');
    expect(configuredDivisor.deductAttendance.toString()).toBe('769.23');
  });

  it('a zero workingDaysPerMonth falls back to 30 rather than blowing up the deduction', () => {
    const out = calcPayroll(
      baseInput({
        employee: {
          id: 'e',
          salaryType: 'Monthly',
          baseSalary: '20000',
          hasSso: false,
          taxBorneByEmployer: false,
          allowanceAmount: 0,
        },
        attendances: absent,
        config: { ...DEFAULT_CONFIG, workingDaysPerMonth: 0 },
      }),
    );
    expect(out.deductAttendance.toString()).toBe('666.67'); // not Infinity
  });
});

describe('calcPayroll — position allowance (customer items 5 & 6)', () => {
  // 13,500 sits UNDER the 15,000 SSO salary cap, so folding a 3,000 allowance
  // into the SSO base would move the deduction 675 → 750. That visible gap is
  // what makes the "does not raise SSO" assertion below meaningful.
  const withAllowance = (allowanceAmount: string | number) =>
    baseInput({
      employee: {
        id: 'emp-1',
        salaryType: 'Monthly',
        baseSalary: '13500',
        hasSso: true,
        taxBorneByEmployer: false,
        allowanceAmount,
      },
    });

  it('pays the allowance as its own income line, separate from base salary', () => {
    const d = calcPayroll(withAllowance(3000));
    expect(d.incomeBase.toString()).toBe('13500');
    expect(d.incomeAllowance.toString()).toBe('3000');
  });

  it('the allowance reaches net pay', () => {
    const without = calcPayroll(withAllowance(0));
    const withIt = calcPayroll(withAllowance(3000));
    expect(withIt.netPay.minus(without.netPay).toString()).toBe('3000');
  });

  it('the allowance does NOT raise the SSO deduction', () => {
    // Decision A0.1: excluded from the ประกันสังคม base pending the customer's
    // accountant. If this ever reads 750 instead of 675, someone folded the
    // allowance into calcSsoParts.
    const without = calcPayroll(withAllowance(0));
    const withIt = calcPayroll(withAllowance(3000));
    expect(without.deductSso.toString()).toBe('675');
    expect(withIt.deductSso.toString()).toBe('675');
  });

  it('the allowance does NOT make an absence cost more', () => {
    // The other half of A0.1, and the one nobody asked for: dailyRateFor reads
    // baseSalary alone, so a day of absence costs 13,500/30 = 450 whether or not
    // the employee holds an allowance. Folding it in would charge 550.
    const absence: AttendanceForPayroll[] = [
      { date: new Date('2026-05-04T00:00:00.000Z'), type: 'Absent', durationMinutes: null },
    ];
    const without = calcPayroll({ ...withAllowance(0), attendances: absence });
    const withIt = calcPayroll({ ...withAllowance(3000), attendances: absence });
    expect(without.deductAttendance.toString()).toBe('450');
    expect(withIt.deductAttendance.toString()).toBe('450');
  });
});

describe('calcPayroll — first month', () => {
  const at = (baseSalary: string, daysOff: number, hasSso = true) =>
    calcPayroll(
      baseInput({
        employee: { ...baseInput().employee, baseSalary, hasSso },
        firstMonthDaysOff: daysOff,
      }),
    );

  it('takes one day of salary (÷30) off for each day before the start date', () => {
    const out = at('12000', 4);
    expect(out.incomeBase.toString()).toBe('10400');
    expect(out.breakdown.firstMonth).toMatchObject({ daysOff: 4 });
  });

  it('charges social security on the reduced salary', () => {
    expect(at('12000', 4).deductSso.toString()).toBe('520');
  });

  it('never goes below zero', () => {
    const out = at('12000', 31);
    expect(out.incomeBase.toString()).toBe('0');
    expect(out.deductSso.toString()).toBe('0');
  });

  it('keeps a day of absence priced on the full salary', () => {
    const out = calcPayroll(
      baseInput({
        firstMonthDaysOff: 10,
        attendances: [{ date: '2026-05-20', type: 'Absent' }],
      }),
    );
    expect(out.deductAttendance.toString()).toBe('1000');
  });

  it('is a full month when omitted', () => {
    const out = calcPayroll(baseInput());
    expect(out.incomeBase.toString()).toBe('30000');
    expect(out.breakdown.firstMonth).toBeNull();
  });
});

describe('calcPayroll — approved OT', () => {
  it('adds approved OT to its own bucket and to net pay, outside the SSO base', () => {
    const plain = calcPayroll(baseInput());
    const out = calcPayroll(baseInput({ overtime: [{ amount: '562.50' }, { amount: '150' }] }));
    expect(out.incomeOt.toString()).toBe('712.5');
    expect(out.incomeOther.toString()).toBe('0');
    expect(out.deductSso.toString()).toBe(plain.deductSso.toString());
    expect(out.netPay.minus(plain.netPay).toString()).toBe('712.5');
  });
});
