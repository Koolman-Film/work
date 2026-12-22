import type { Prisma } from '@prisma/client';

/**
 * Leaves out the drafts of people who have since left (พ้นสภาพ).
 *
 * The payroll run skips them, so such a draft can never be recalculated or
 * published: it only sits on the page and in its totals. Published and locked
 * slips are money that was paid and always stay.
 */
export const WITHOUT_LEAVER_DRAFTS = {
  NOT: { status: 'Draft', employee: { status: 'Archived' } },
} as const satisfies Prisma.PayrollWhereInput;
