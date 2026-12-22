/**
 * `attendance-late-check` — daily cron that summarizes who hasn't
 * checked in yet by the late-tolerance window.
 *
 * When: 10:00 Bangkok time daily (= 03:00 UTC), an hour after the usual 09:00
 * start. Anyone whose own shift starts later than that is left out: at 10:00
 * they are not late yet. There is no second run, so a late-shift no-show never
 * rings the bell; the live board still lists them.
 *
 * Emits ONE summary bell notification per day rather than per-employee.
 * Rationale: an admin overseeing 30 employees with 5 lates would
 * otherwise get 5 individual bell pings. The summary form + link to
 * /admin/attendance/live gives the same info without the spam.
 *
 * Who counts follows each person's WorkSchedule, Sundays included: with nobody
 * scheduled there is nothing to send. Company holidays are skipped (admins
 * shouldn't see "5 พนักงานยังไม่เช็คอินวันนี้" alerts on New Year's day).
 */

import { isScheduledWorkday, shiftStartsAfter } from '@/lib/attendance/schedule';
import { prisma } from '@/lib/db/prisma';
import { employeesWithoutSchedule } from '@/lib/employee/no-schedule';
import { holidayAppliesToBranch, isCompanyHoliday } from '@/lib/leave/holiday-scope';
import { notifyAdminsInApp } from '@/lib/notifications/in-app-bell';
import { inngest } from '../client';

/** When this runs, as minutes since midnight in Bangkok — keep with the cron. */
const RUNS_AT_MIN = 10 * 60;

function bangkokTodayUtcMidnight(): Date {
  const ymd = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  return new Date(`${ymd}T00:00:00.000Z`);
}

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export const attendanceLateCheck = inngest.createFunction(
  {
    id: 'attendance-late-check',
    triggers: [
      // 10:00 Bangkok daily = 03:00 UTC.
      { cron: 'TZ=Asia/Bangkok 0 10 * * *' },
    ],
  },
  async ({ step }) => {
    const today = bangkokTodayUtcMidnight();
    const todayDow = today.getUTCDay(); // 0=Sunday

    // Skip company holidays outright. A branch-only closure doesn't skip the
    // run — it only drops that branch's staff from the list below.
    const holiday = await step.run('check-holiday', async () =>
      prisma.holiday.findFirst({
        where: { date: today, archivedAt: null },
        select: { name: true, branchIds: true },
      }),
    );
    if (holiday && isCompanyHoliday(holiday)) {
      return { skipped: true, reason: 'holiday', holidayName: holiday.name };
    }

    // Find active employees + today's check-ins + today's approved leave.
    const [activeEmployees, checkedIn, onLeave] = await Promise.all([
      step.run('active-employees', async () =>
        prisma.employee.findMany({
          where: {
            archivedAt: null,
            status: { not: 'Archived' },
            canCheckIn: true,
          },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            nickname: true,
            branchId: true,
            workSchedule: {
              select: {
                lateToleranceMin: true,
                days: { select: { dayOfWeek: true, startTime: true } },
              },
            },
          },
        }),
      ),
      step.run('today-checkins', async () =>
        prisma.attendance.findMany({
          where: { date: today, type: 'CheckIn' },
          select: { employeeId: true },
        }),
      ),
      step.run('today-on-leave', async () =>
        prisma.attendance.findMany({
          where: { date: today, type: 'OnLeave' },
          select: { employeeId: true },
        }),
      ),
    ]);

    const checkedInSet = new Set(checkedIn.map((c) => c.employeeId));
    const onLeaveSet = new Set(onLeave.map((c) => c.employeeId));

    // Only employees due by now count as "ยังไม่เช็คอิน". Company holidays
    // already returned above; a branch closure is per employee (home branch).
    // The WorkSchedule excludes their own days off (a Mon/Wed/Fri worker on a
    // Saturday; everyone on Mon–Sat, or without a schedule, on a Sunday).
    const notCheckedIn = activeEmployees.filter(
      (e) =>
        !checkedInSet.has(e.id) &&
        !onLeaveSet.has(e.id) &&
        isScheduledWorkday(
          e.workSchedule?.days.map((d) => d.dayOfWeek),
          todayDow,
          !!holiday && holidayAppliesToBranch(holiday, e.branchId),
        ) &&
        !shiftStartsAfter(e.workSchedule, todayDow, RUNS_AT_MIN),
    );

    if (notCheckedIn.length === 0) {
      return { skipped: true, reason: 'all-checked-in' };
    }

    // How many of the employees in `notCheckedIn` (not the whole org) have no
    // WorkSchedule at all. `employeesWithoutSchedule` — the shared query and
    // the ONLY source of truth for "who lacks a schedule" — is called with
    // 'all' because this cron has no admin/branch context to scope by, but we
    // then intersect its result with `notCheckedIn` by employee id. That
    // intersection is what makes the bell sentence ("N ยังไม่เช็คอิน (M คน
    // ในจำนวนนี้ยังไม่ได้ตั้งตารางงาน)") true by construction: M can never
    // exceed N, and an empty `notCheckedIn` (the early-return above) always
    // yields an empty intersection, so returning early loses nothing.
    const countWithoutSchedule = await step.run('count-without-schedule', async () => {
      const withoutScheduleIds = new Set((await employeesWithoutSchedule('all')).map((e) => e.id));
      return notCheckedIn.filter((e) => withoutScheduleIds.has(e.id)).length;
    });

    // Summary notification → admin bell. Names truncated to first 5 for
    // the snippet; full list lives on /admin/attendance/live.
    await step.run('notify-admins', async () => {
      await notifyAdminsInApp({
        kind: 'attendance.late-summary',
        date: ymd(today),
        countNotCheckedIn: notCheckedIn.length,
        sampleEmployeeNames: notCheckedIn
          .slice(0, 5)
          .map((e) => (e.nickname?.trim() || e.firstName).trim()),
        countWithoutSchedule,
      });
    });

    return {
      notified: true,
      countNotCheckedIn: notCheckedIn.length,
      activeEmployeeCount: activeEmployees.length,
      countWithoutSchedule,
    };
  },
);
