import { Prisma } from '@prisma/client';
import { auditLog } from '@/lib/audit/log';
import { prisma } from '@/lib/db/prisma';
import type { AdjustmentFormData } from './adjustment-schema';

/** Insert every line or none, then audit each. Shared by the registry form and
 *  the payroll row modal. */
export async function createAdjustmentLines(
  lines: readonly AdjustmentFormData[],
  actorId: string,
  metadata: { source: string; via?: string },
): Promise<void> {
  const created = await prisma.$transaction(
    lines.map((l) =>
      prisma.payrollAdjustment.create({
        data: { ...l, amount: new Prisma.Decimal(l.amount) },
        select: { id: true },
      }),
    ),
  );
  for (const [i, row] of created.entries()) {
    auditLog({
      actorId,
      action: 'payrollAdjustment.create',
      entityType: 'PayrollAdjustment',
      entityId: row.id,
      after: { ...lines[i] },
      metadata,
    });
  }
}
