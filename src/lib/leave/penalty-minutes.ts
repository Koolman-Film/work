/**
 * Minutes of leave entitlement consumed by attendance penalties an admin chose
 * to settle with leave. The mirror of usedMinutes (balance.ts): same shape,
 * same year bucketing, different source table.
 *
 * Two variants because the balance module reads two ways — per-type inside a
 * loop, and one grouped query for report pages. Each caller uses the variant
 * matching how it already fetches `used`, so this adds no new query pattern.
 */

import { prisma } from '@/lib/db/prisma';

type TxClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Penalty minutes for one employee, one leave type, one leave year. */
export async function penaltyMinutes(
  employeeId: string,
  leaveTypeId: string,
  year: number,
  db: TxClient = prisma,
): Promise<number> {
  const rows = await db.attendancePenaltySettlement.findMany({
    where: { employeeId, leaveTypeId, periodYear: year, deletedAt: null },
    select: { minutes: true },
  });
  return rows.reduce((sum, r) => sum + r.minutes, 0);
}

/** Bulk variant for report pages. Key: `${employeeId}:${leaveTypeId}`. */
export async function penaltyMinutesBy(
  employeeIds: readonly string[],
  year: number,
  db: TxClient = prisma,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (employeeIds.length === 0) return out;

  const grouped = await db.attendancePenaltySettlement.groupBy({
    by: ['employeeId', 'leaveTypeId'],
    where: { employeeId: { in: [...employeeIds] }, periodYear: year, deletedAt: null },
    _sum: { minutes: true },
  });
  for (const g of grouped) {
    out.set(`${g.employeeId}:${g.leaveTypeId}`, g._sum.minutes ?? 0);
  }
  return out;
}

/** Minutes already paid out as money, keyed `${employeeId}:${leaveTypeId}`. */
export async function paidOutMinutesBy(
  employeeIds: readonly string[],
  year: number,
  db: TxClient = prisma,
): Promise<Map<string, number>> {
  if (employeeIds.length === 0) return new Map();
  // Unique per employee, type and year, so there is nothing to sum.
  const rows = await db.leavePayout.findMany({
    where: { employeeId: { in: [...employeeIds] }, periodYear: year },
    select: { employeeId: true, leaveTypeId: true, minutes: true },
  });
  return new Map(rows.map((r) => [`${r.employeeId}:${r.leaveTypeId}`, r.minutes]));
}

/**
 * Everything that uses up an entitlement besides leave taken: penalties settled
 * with leave, and days paid out. Every balance and over-quota calculation must
 * subtract THIS; `penaltyMinutes` and `paidOutMinutesBy` alone are for showing
 * where the days went.
 */
export async function spentMinutesBy(
  employeeIds: readonly string[],
  year: number,
  db: TxClient = prisma,
): Promise<Map<string, number>> {
  const out = new Map(await penaltyMinutesBy(employeeIds, year, db));
  for (const [key, minutes] of await paidOutMinutesBy(employeeIds, year, db)) {
    out.set(key, (out.get(key) ?? 0) + minutes);
  }
  return out;
}

/** `spentMinutesBy` for one employee and one leave type. */
export async function spentMinutes(
  employeeId: string,
  leaveTypeId: string,
  year: number,
  db: TxClient = prisma,
): Promise<number> {
  const all = await spentMinutesBy([employeeId], year, db);
  return all.get(`${employeeId}:${leaveTypeId}`) ?? 0;
}
