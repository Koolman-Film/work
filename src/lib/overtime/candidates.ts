import { type PermittedBranches, viaEmployeeBranchScope } from '@/lib/auth/branch-scope';
import { prisma } from '@/lib/db/prisma';
import { employeeDisplayName } from '@/lib/employee/display-name';
import { HOLIDAY_SCOPE_SELECT, holidayYmdLookup } from '@/lib/leave/holiday-scope';
import { getLeaveConfig } from '@/lib/leave/leave-config';
import { type OtRateType, overtimeMinutes, splitHolidayMinutes } from './rate';

export type OtCandidate = {
  attendanceId: string;
  employeeId: string;
  employeeName: string;
  date: string; // YYYY-MM-DD
  /** Worked on a weekly day off or public holiday. */
  isHoliday: boolean;
  clockIn: string | null; // HH:MM
  clockOut: string; // HH:MM
  /** End of normal hours that day, HH:MM. */
  scheduledEnd: string;
  /** Nobody checked out: the 22:00 job closed the row, so the real end is
   *  unknown and only normal hours are suggested. Holidays only — a workday
   *  row closed by the job is not OT evidence at all and is never listed. */
  forgotCheckOut: boolean;
  /** Minutes to pay as OT (outside normal hours). */
  minutesOver: number;
  /** Minutes inside normal hours on a holiday (×1). 0 on a workday. */
  holidayWorkMinutes: number;
  /** Suggested rate from the employee's defaults (null = legal rates). */
  defaultOtRateType: OtRateType | null;
  defaultOtRatePerHour: string | null;
  defaultOtMultiplier: string | null;
};

/** "HH:MM" of a Date in Asia/Bangkok. */
function hhmm(d: Date): string {
  return d.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** Day-of-week (0=Sun..6=Sat) of a @db.Date value. A @db.Date is stored at UTC
 *  midnight, which is the same calendar day in Bangkok. */
function bangkokDow(date: Date): number {
  return date.getUTCDay();
}

/** 22:00:00.000 Bangkok = 15:00:00.000 UTC of the same @db.Date. */
const FORCED_CHECKOUT_OFFSET_MS = 15 * 60 * 60 * 1000;

/**
 * True when the end-of-day job closed this row, not the employee
 * (inngest/functions/attendance-force-checkout-eod.ts writes exactly
 * 22:00:00.000). A real tap carries seconds. An admin-keyed row is trusted.
 *
 * Roughly half of all check-ins end this way, so without this check the list
 * would offer four hours of paid OT to everyone who forgot to check out.
 */
export function isForcedCheckOut(row: { date: Date; clockOutAt: Date; source: string }): boolean {
  return (
    row.source !== 'Manual' &&
    row.clockOutAt.getTime() === row.date.getTime() + FORCED_CHECKOUT_OFFSET_MS
  );
}

/** Normal hours count as holiday work (×1) up to 8 h; anything over is OT. */
const HOLIDAY_WORK_CAP_MIN = 8 * 60;

/**
 * Live OT candidates for a month, minus any date that already has an
 * OvertimeEntry (Approved or Rejected):
 *   - workday: clock-out beat the scheduled end by ≥ otThresholdMinutes;
 *   - holiday (weekly day off or public holiday): any shift of at least that
 *     length, split into normal hours and OT.
 */
export async function getOtCandidates(
  args: {
    ym: string; // "YYYY-MM"
    employeeId?: string;
  },
  permitted: PermittedBranches,
): Promise<OtCandidate[]> {
  const [yStr, mStr] = args.ym.split('-');
  const y = Number(yStr);
  const m = Number(mStr); // 1-12
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 1));
  const scope = {
    ...(args.employeeId ? { employeeId: args.employeeId } : {}),
    ...viaEmployeeBranchScope(permitted),
  };

  const [cfg, leaveCfg, holidays, rows, decided] = await Promise.all([
    prisma.payrollConfig.findFirst({ select: { otThresholdMinutes: true } }),
    getLeaveConfig(),
    prisma.holiday.findMany({ where: { archivedAt: null }, select: HOLIDAY_SCOPE_SELECT }),
    prisma.attendance.findMany({
      where: {
        type: 'CheckIn',
        deletedAt: null,
        clockOutAt: { not: null },
        date: { gte: start, lt: end },
        ...scope,
      },
      select: {
        id: true,
        employeeId: true,
        date: true,
        source: true,
        clockInAt: true,
        clockOutAt: true,
        employee: {
          select: {
            branchId: true,
            firstName: true,
            lastName: true,
            nickname: true,
            defaultOtRateType: true,
            defaultOtRatePerHour: true,
            defaultOtMultiplier: true,
            workSchedule: {
              select: { days: { select: { dayOfWeek: true, startTime: true, endTime: true } } },
            },
          },
        },
      },
    }),
    // Existing decisions (Approved or Rejected, non-deleted) to exclude.
    prisma.overtimeEntry.findMany({
      where: { date: { gte: start, lt: end }, deletedAt: null, ...scope },
      select: { employeeId: true, date: true },
    }),
  ]);
  const threshold = cfg?.otThresholdMinutes ?? 30;
  const holidaysFor = holidayYmdLookup(holidays);
  const decidedKey = new Set(
    decided.map((d) => `${d.employeeId}:${d.date.toISOString().slice(0, 10)}`),
  );

  const out: OtCandidate[] = [];
  for (const r of rows) {
    if (!r.clockOutAt) continue;
    const date = r.date.toISOString().slice(0, 10);
    if (decidedKey.has(`${r.employeeId}:${date}`)) continue;
    const e = r.employee;
    const days = e.workSchedule?.days ?? [];
    const sched = days.find((d) => d.dayOfWeek === bangkokDow(r.date));
    const isPublicHoliday = holidaysFor(e.branchId).has(date);
    // No schedule → a day off cannot be told from a workday; only a public
    // holiday is certain.
    if (!sched && days.length === 0 && !isPublicHoliday) continue;
    const isHoliday = isPublicHoliday || !sched;
    const forced = isForcedCheckOut({ date: r.date, clockOutAt: r.clockOutAt, source: r.source });
    const clockIn = r.clockInAt ? hhmm(r.clockInAt) : null;
    const clockOut = hhmm(r.clockOutAt);

    let scheduledEnd: string;
    let minutesOver: number;
    let holidayWorkMinutes = 0;
    if (isHoliday) {
      // A day off has no hours of its own: use the person's usual ones.
      const usual = sched ?? days[0];
      const normal = {
        start: usual?.startTime ?? leaveCfg.morningStart,
        end: usual?.endTime ?? leaveCfg.afternoonEnd,
        breakStart: leaveCfg.morningEnd,
        breakEnd: leaveCfg.afternoonStart,
      };
      scheduledEnd = normal.end;
      const split = splitHolidayMinutes(
        clockIn ?? normal.start,
        forced ? normal.end : clockOut,
        normal,
      );
      holidayWorkMinutes = Math.min(split.work, HOLIDAY_WORK_CAP_MIN);
      minutesOver = split.ot + (split.work - holidayWorkMinutes);
      if (minutesOver + holidayWorkMinutes < threshold) continue;
    } else {
      if (!sched || forced) continue;
      scheduledEnd = sched.endTime;
      minutesOver = overtimeMinutes(sched.endTime, clockOut);
      if (minutesOver < threshold) continue;
    }

    out.push({
      attendanceId: r.id,
      employeeId: r.employeeId,
      employeeName: employeeDisplayName(e),
      date,
      isHoliday,
      clockIn,
      clockOut,
      scheduledEnd,
      forgotCheckOut: forced,
      minutesOver,
      holidayWorkMinutes,
      defaultOtRateType: e.defaultOtRateType,
      defaultOtRatePerHour: e.defaultOtRatePerHour ? String(e.defaultOtRatePerHour) : null,
      defaultOtMultiplier: e.defaultOtMultiplier ? String(e.defaultOtMultiplier) : null,
    });
  }
  out.sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : a.employeeName.localeCompare(b.employeeName),
  );
  return out;
}
