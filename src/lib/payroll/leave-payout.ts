/**
 * Unused leave paid out as money.
 *
 * Leave does not carry over: what is left of a type marked `payoutUnused` is
 * paid on that year's December payslip at the ordinary day rate. The balance is
 * the live one, so approved leave still to be taken this year is already out of
 * it. Publishing writes a `LeavePayout` row, which uses the balance up (see
 * `spentMinutes` in leave/penalty-minutes.ts): a paid day cannot be taken too.
 *
 * Only an entitlement row an admin can see is paid. Someone without one still
 * shows the type's default quota on screen, but that is a guess, not a balance.
 *
 * People marked as left are not in the payroll run, so they are not paid.
 */

import Decimal from 'decimal.js';
import type { prisma } from '@/lib/db/prisma';
import { lockEntitlements, remainingByTypeForEmployees } from '@/lib/leave/balance';
import { getLeaveConfig } from '@/lib/leave/leave-config';
import { standardDayMinutes } from '@/lib/leave/units';
import { type DayRateEmployee, dailyRateFor } from './day-rate';

type Db = Parameters<Parameters<typeof prisma.$transaction>[0]>[0] | typeof prisma;

export type LeavePayoutLine = {
  leaveTypeId: string;
  leaveType: { name: string; nameByLocale: unknown };
  minutes: number;
  /** `minutes` in standard days, to two decimals. For display only. */
  days: number;
  perDay: Decimal;
  amount: Decimal;
};

/** The leave year paid out in `month` (YYYY-MM), or null outside December. */
export function payoutYearOf(month: string): number | null {
  return month.endsWith('-12') ? Number(month.slice(0, 4)) : null;
}

export const payoutDays = (minutes: number, std: number): number =>
  new Decimal(minutes).dividedBy(std).toDecimalPlaces(2).toNumber();

/** Null when there is nothing to pay: unlimited, used up or overdrawn. */
export function priceLeavePayout(args: {
  remaining: number | null | undefined;
  employee: DayRateEmployee;
  workingDaysPerMonth: number;
  standardDayMinutes: number;
}): { minutes: number; days: number; perDay: Decimal; amount: Decimal } | null {
  const { remaining, employee, workingDaysPerMonth, standardDayMinutes: std } = args;
  if (remaining == null || remaining <= 0) return null;
  const perDay = dailyRateFor(employee, 0, workingDaysPerMonth);
  const amount = perDay.times(remaining).dividedBy(std).toDecimalPlaces(2);
  if (amount.lte(0)) return null;
  return { minutes: remaining, days: payoutDays(remaining, std), perDay, amount };
}

const payoutTypes = (db: Db) =>
  db.leaveType.findMany({
    where: { payoutUnused: true, archivedAt: null },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, nameByLocale: true },
  });

/** What each employee is owed in `month`. Empty outside December or when off. */
export async function loadLeavePayouts(
  db: Db,
  month: string,
  employees: readonly ({ id: string } & {
    salaryType: DayRateEmployee['salaryType'];
    baseSalary: { toString(): string };
  })[],
  workingDaysPerMonth: number,
): Promise<Map<string, LeavePayoutLine[]>> {
  const out = new Map<string, LeavePayoutLine[]>();
  const year = payoutYearOf(month);
  if (year === null || employees.length === 0) return out;
  const types = await payoutTypes(db);
  if (types.length === 0) return out;

  const ids = employees.map((e) => e.id);
  const [remaining, entitlements, leaveConfig] = await Promise.all([
    remainingByTypeForEmployees(ids, year, db),
    db.leaveEntitlement.findMany({
      where: {
        employeeId: { in: ids },
        leaveTypeId: { in: types.map((t) => t.id) },
        periodYear: year,
      },
      select: { employeeId: true, leaveTypeId: true },
    }),
    getLeaveConfig(),
  ]);
  const hasRow = new Set(entitlements.map((e) => `${e.employeeId}:${e.leaveTypeId}`));
  const std = standardDayMinutes(leaveConfig);

  for (const emp of employees) {
    const lines: LeavePayoutLine[] = [];
    for (const type of types) {
      if (!hasRow.has(`${emp.id}:${type.id}`)) continue;
      const priced = priceLeavePayout({
        remaining: remaining[emp.id]?.[type.id],
        employee: { salaryType: emp.salaryType, baseSalary: emp.baseSalary.toString() },
        workingDaysPerMonth,
        standardDayMinutes: std,
      });
      if (!priced) continue;
      lines.push({
        leaveTypeId: type.id,
        leaveType: { name: type.name, nameByLocale: type.nameByLocale },
        ...priced,
      });
    }
    if (lines.length > 0) out.set(emp.id, lines);
  }
  return out;
}

/**
 * Hold the balances a publish is about to pay out, so an approval in flight
 * cannot spend the same days. Call before reading them. No-op when nothing is
 * paid out this month.
 */
export async function lockPayoutBalances(
  db: Db,
  month: string,
  employeeId?: string,
): Promise<void> {
  const year = payoutYearOf(month);
  if (year === null) return;
  const types = await payoutTypes(db);
  if (types.length === 0) return;
  const employees = await db.employee.findMany({
    where: { status: { not: 'Archived' }, ...(employeeId ? { id: employeeId } : {}) },
    select: { id: true },
  });
  await lockEntitlements(
    db,
    employees.flatMap((e) => types.map((t) => ({ employeeId: e.id, leaveTypeId: t.id, year }))),
  );
}
