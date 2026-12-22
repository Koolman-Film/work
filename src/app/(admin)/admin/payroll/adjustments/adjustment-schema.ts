import { z } from 'zod';

/**
 * Form schema for PayrollAdjustment (เงินเพิ่ม/เงินลด).
 *
 * The UI exposes three frequency choices; storage is two month fields
 * (see prisma/schema.prisma PayrollAdjustment doc-comment):
 *   once    → endMonth = startMonth
 *   monthly → endMonth = null (open-ended)
 *   range   → both, validated startMonth <= endMonth
 */

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const Schema = z
  .object({
    employeeId: z.string().uuid('กรุณาเลือกพนักงาน'),
    kind: z.enum(['Income', 'Deduction'], { message: 'กรุณาเลือกประเภท' }),
    reason: z.string().trim().min(1, 'กรุณากรอกรายการ').max(200),
    amount: z
      .string()
      .trim()
      .regex(/^\d+(\.\d{1,2})?$/, 'จำนวนเงินไม่ถูกต้อง (เช่น 1500 หรือ 1500.50)')
      .refine((v) => Number(v) > 0, 'จำนวนเงินต้องมากกว่า 0'),
    frequency: z.enum(['once', 'monthly', 'range'], { message: 'กรุณาเลือกความถี่' }),
    startMonth: z.string().regex(MONTH_RE, 'รูปแบบเดือนไม่ถูกต้อง'),
    endMonth: z
      .string()
      .regex(MONTH_RE, 'รูปแบบเดือนสิ้นสุดไม่ถูกต้อง')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    note: z
      .string()
      .trim()
      .max(500)
      .optional()
      .or(z.literal('').transform(() => undefined)),
  })
  .superRefine((data, ctx) => {
    if (data.frequency === 'range') {
      if (!data.endMonth) {
        ctx.addIssue({ code: 'custom', path: ['endMonth'], message: 'กรุณาเลือกเดือนสิ้นสุด' });
      } else if (data.endMonth < data.startMonth) {
        ctx.addIssue({
          code: 'custom',
          path: ['endMonth'],
          message: 'เดือนสิ้นสุดต้องไม่ก่อนเดือนเริ่มต้น',
        });
      }
    }
  });

export type AdjustmentFormData = {
  employeeId: string;
  // Read side: a row loaded from the database can already be any kind.
  // The zod submit schema above stays narrow on purpose — nothing should be
  // able to CREATE a Tax adjustment until M2 builds the UI for it.
  kind: 'Income' | 'Deduction' | 'Tax';
  reason: string;
  amount: string;
  startMonth: string;
  endMonth: string | null;
  note: string | null;
};

/** Map the validated 3-way frequency onto the 2-field storage shape. */
function toStorage(parsed: z.infer<typeof Schema>): AdjustmentFormData {
  const endMonth =
    parsed.frequency === 'once'
      ? parsed.startMonth
      : parsed.frequency === 'monthly'
        ? null
        : (parsed.endMonth as string);
  return {
    employeeId: parsed.employeeId,
    kind: parsed.kind,
    reason: parsed.reason,
    amount: parsed.amount,
    startMonth: parsed.startMonth,
    endMonth,
    note: parsed.note ?? null,
  };
}

export type ReadFormResult =
  | { success: true; data: AdjustmentFormData }
  | { success: false; error: string };

type Line = Record<'kind' | 'reason' | 'amount', FormDataEntryValue | null>;

function readLine(formData: FormData, line: Line): ReadFormResult {
  const parsed = Schema.safeParse({
    employeeId: formData.get('employeeId'),
    ...line,
    frequency: formData.get('frequency'),
    startMonth: formData.get('startMonth'),
    endMonth: formData.get('endMonth') ?? undefined,
    note: formData.get('note') ?? undefined,
  });
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? 'ข้อมูลไม่ถูกต้อง' };
  }
  return { success: true, data: toStorage(parsed.data) };
}

/** One adjustment — the edit form. */
export function readForm(formData: FormData): ReadFormResult {
  return readLine(formData, {
    kind: formData.get('kind'),
    reason: formData.get('reason'),
    amount: formData.get('amount'),
  });
}

/** Bounds one submit; far above the most lines anyone keys for a person. */
export const MAX_LINES = 20;

export type ReadLinesResult =
  | { success: true; data: AdjustmentFormData[] }
  | { success: false; error: string };

/**
 * Several adjustments for one employee. `kind`, `reason` and `amount` repeat
 * once per line; employee, frequency, months and note are shared. All or
 * nothing: one bad line rejects the submit and names itself.
 */
export function readLinesForm(formData: FormData): ReadLinesResult {
  const kinds = formData.getAll('kind');
  const reasons = formData.getAll('reason');
  const amounts = formData.getAll('amount');
  if (kinds.length === 0 || kinds.length !== reasons.length || kinds.length !== amounts.length)
    return { success: false, error: 'ข้อมูลไม่ถูกต้อง' };
  if (kinds.length > MAX_LINES)
    return { success: false, error: `เพิ่มได้ครั้งละไม่เกิน ${MAX_LINES} รายการ` };

  const data: AdjustmentFormData[] = [];
  for (const [i, kind] of kinds.entries()) {
    const line = readLine(formData, {
      kind,
      reason: reasons[i] ?? null,
      amount: amounts[i] ?? null,
    });
    if (!line.success) {
      return {
        success: false,
        error: kinds.length > 1 ? `รายการที่ ${i + 1}: ${line.error}` : line.error,
      };
    }
    data.push(line.data);
  }
  return { success: true, data };
}

/** Derive the UI frequency choice back from the stored month window. */
export function frequencyOf(
  startMonth: string,
  endMonth: string | null,
): 'once' | 'monthly' | 'range' {
  if (endMonth === null) return 'monthly';
  if (endMonth === startMonth) return 'once';
  return 'range';
}
