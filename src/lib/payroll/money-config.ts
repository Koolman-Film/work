import { Prisma } from '@prisma/client';
import { z } from 'zod';

/**
 * Validation + conversion for the Payroll money-config form.
 *
 * Lives outside the `'use server'` action module because a server-action
 * file may only export async functions — this pure schema/converter must
 * be importable by both the action and its unit tests.
 *
 * Money is validated as a numeric string and persisted via `Prisma.Decimal`
 * built from that string, so values never round-trip through a JS float.
 */

const MONEY_MAX = 9_999_999.99;

/** A non-negative money string with up to 2 decimal places, within [min, max]. */
function money(label: string, min: number) {
  return z
    .string()
    .trim()
    .refine((s) => /^\d+(\.\d{1,2})?$/.test(s), `${label}: ต้องเป็นตัวเลข (ทศนิยมไม่เกิน 2 ตำแหน่ง)`)
    .refine((s) => {
      const n = Number(s);
      return n >= min && n <= MONEY_MAX;
    }, `${label}: ต้องอยู่ระหว่าง ${min.toLocaleString()}–${MONEY_MAX.toLocaleString()}`);
}

/** An OT rate: 1.00–9.99, up to 2 decimals. */
function multiplier(label: string) {
  return z
    .string()
    .trim()
    .refine((s) => /^\d+(\.\d{1,2})?$/.test(s), `${label}: ต้องเป็นตัวเลข (ทศนิยมไม่เกิน 2 ตำแหน่ง)`)
    .refine((s) => {
      const n = Number(s);
      return n >= 1 && n <= 9.99;
    }, `${label}: ต้องอยู่ระหว่าง 1.00–9.99`);
}

/** A day of the month, or blank (= null = not set). */
function dayOfMonth(label: string) {
  return z
    .string()
    .trim()
    .regex(/^(|[1-9]|[12]\d|3[01])$/, `${label}: ต้องเป็นวันที่ 1–31 หรือเว้นว่าง`)
    .optional()
    .default('')
    .transform((s) => (s === '' ? null : Number(s)));
}

const optionalDate = (label: string) =>
  z
    .string()
    .trim()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/, `${label}: ต้องเป็นวันที่ (YYYY-MM-DD) หรือเว้นว่าง`)
    .optional()
    .default('');

export const payrollMoneySchema = z
  .object({
    // SSO. Rate entered as a percent (0–100, ≤2 dp); stored as a /100 fraction.
    ssoRatePercent: z
      .string()
      .trim()
      .refine(
        (s) => /^\d+(\.\d{1,2})?$/.test(s),
        'อัตราประกันสังคม: ต้องเป็นตัวเลข (ทศนิยมไม่เกิน 2 ตำแหน่ง)',
      )
      .refine((s) => {
        const n = Number(s);
        return n >= 0 && n <= 100;
      }, 'อัตราประกันสังคม: ต้องอยู่ระหว่าง 0–100%'),
    ssoSalaryCap: money('เพดานเงินเดือน (ประกันสังคม)', 0.01),
    ssoAmountCap: money('เพดานเงินสมทบ (ประกันสังคม)', 0.01),
    // OT.
    otMultiplier: multiplier('ตัวคูณ OT วันทำงาน'),
    otHolidayWorkMultiplier: multiplier('ตัวคูณทำงานวันหยุด'),
    otHolidayOtMultiplier: multiplier('ตัวคูณ OT วันหยุด'),
    workingDaysPerMonth: z.coerce.number().int('วันทำงาน/เดือน: ต้องเป็นจำนวนเต็ม').min(1).max(31),
    otThresholdMinutes: z.coerce.number().int('เกณฑ์นาที OT: ต้องเป็นจำนวนเต็ม').min(0).max(480),
    // Deductions.
    absentDeductionPerDay: money('หักขาดงาน/วัน', 0),
    lateDeduction: money('หักมาสาย', 0),
    earlyLeaveDeduction: money('หักออกก่อนเวลา', 0),
    // Cash-advance limits.
    advanceMinRemaining: money('ขั้นต่ำเงินคงเหลือ (เบิกล่วงหน้า)', 0),
    // Bounded at 27 rather than 28+: the window ends ON cutoffDay (max 28), and a
    // window that long would block essentially every day of the month. Keeping the
    // ceiling below the cutoff's own bound makes "blocked all month" unreachable
    // by configuration alone.
    // Ceiling on over-quota LEAVE recovered per payroll month, as a percent of
    // base salary. 0 = no cap (collect everything), NOT "collect nothing".
    leaveDeductMaxPercent: z.coerce
      .number()
      .int('เพดานหักวันลา: ต้องเป็นจำนวนเต็ม')
      .min(0, 'เพดานหักวันลา: ต้องไม่ติดลบ')
      .max(100, 'เพดานหักวันลา: ต้องไม่เกิน 100%'),
    advanceBlackoutDays: z.coerce
      .number()
      .int('ช่วงห้ามเบิก: ต้องเป็นจำนวนเต็ม')
      .min(0, 'ช่วงห้ามเบิก: ต้องไม่ติดลบ')
      .max(27, 'ช่วงห้ามเบิก: ต้องไม่เกิน 27 วัน'),
    // Master switch for derived absence. Empty string (the default state of the
    // form field) means OFF — not "today" — so an admin who never touches this
    // field can never switch the feature on by saving some other setting.
    absenceDerivedFrom: optionalDate('วันเริ่มคิดขาดงาน'),
    // First-month proration, same blank = OFF rule.
    firstMonthProrationFrom: optionalDate('วันเริ่มคิดเงินเดือนเดือนแรกตามวัน'),
    // Days of the month employees may request an advance. Both blank = any day.
    advanceFromDay: dayOfMonth('วันแรกที่กดเบิกได้'),
    advanceToDay: dayOfMonth('วันสุดท้ายที่กดเบิกได้'),
  })
  .superRefine((d, ctx) => {
    const { advanceFromDay: from, advanceToDay: to } = d;
    if ((from === null) !== (to === null)) {
      ctx.addIssue({ code: 'custom', message: 'วันที่กดเบิกได้: กรุณาใส่ทั้งวันแรกและวันสุดท้าย หรือเว้นว่างทั้งคู่' });
    } else if (from !== null && to !== null && from > to) {
      ctx.addIssue({ code: 'custom', message: 'วันที่กดเบิกได้: วันแรกต้องไม่เกินวันสุดท้าย' });
    }
  });

export type PayrollMoneyInput = z.infer<typeof payrollMoneySchema>;

/** Map validated form input to a Prisma update payload (Decimal-safe). */
export function toPayrollConfigData(input: PayrollMoneyInput): Prisma.PayrollConfigUpdateInput {
  return {
    ssoRate: new Prisma.Decimal(input.ssoRatePercent).div(100),
    ssoSalaryCap: new Prisma.Decimal(input.ssoSalaryCap),
    ssoAmountCap: new Prisma.Decimal(input.ssoAmountCap),
    otMultiplier: new Prisma.Decimal(input.otMultiplier),
    otHolidayWorkMultiplier: new Prisma.Decimal(input.otHolidayWorkMultiplier),
    otHolidayOtMultiplier: new Prisma.Decimal(input.otHolidayOtMultiplier),
    workingDaysPerMonth: input.workingDaysPerMonth,
    otThresholdMinutes: input.otThresholdMinutes,
    absentDeductionPerDay: new Prisma.Decimal(input.absentDeductionPerDay),
    lateDeduction: new Prisma.Decimal(input.lateDeduction),
    earlyLeaveDeduction: new Prisma.Decimal(input.earlyLeaveDeduction),
    advanceMinRemaining: new Prisma.Decimal(input.advanceMinRemaining),
    advanceBlackoutDays: input.advanceBlackoutDays,
    leaveDeductMaxPercent: input.leaveDeductMaxPercent,
    // Empty => null => feature OFF. Parsed as UTC midnight to match @db.Date,
    // which every other date column in this schema stores that way.
    absenceDerivedFrom: dateOrNull(input.absenceDerivedFrom),
    firstMonthProrationFrom: dateOrNull(input.firstMonthProrationFrom),
    advanceFromDay: input.advanceFromDay,
    advanceToDay: input.advanceToDay,
  };
}

const dateOrNull = (ymd: string) => (ymd ? new Date(`${ymd}T00:00:00.000Z`) : null);
