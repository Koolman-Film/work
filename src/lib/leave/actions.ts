'use server';

/**
 * Leave-request Server Actions for the LIFF flow.
 *
 *   - submitLeaveRequest(input) — employee proposes a date range.
 *   - cancelLeaveRequest(id)    — employee withdraws an unapproved request.
 *
 * Admin-side actions (approve / reject + Attendance expansion) live in
 * src/lib/leave/admin.ts (W4c).
 *
 * Validation policy:
 *   - startDate ≤ endDate (else error)
 *   - startDate ≥ today − MAX_BACKDATE_DAYS (workers may back-date up to a
 *     week — "forgot to file yesterday's sick leave". Anything older is an
 *     admin job: they record it on-behalf via /admin/leave/new, which allows
 *     any past date — see adminCreateLeaveRequest in ./admin.ts).
 *   - endDate ≤ today + 365d (sanity bound; nobody books a year-long leave)
 *   - reason: required, ≤500 chars
 *   - leaveType must exist + not archived
 *   - employee is not archived + canCheckIn (same gate as attendance)
 *
 * Idempotency / overlap policy:
 *   - We REJECT submissions where any day in the range overlaps an
 *     existing Pending or Approved LeaveRequest for the same employee.
 *     Admins can override later by approving the new one and rejecting
 *     the old one manually — but we don't allow employees to submit two
 *     competing requests for the same week.
 */

import type { Employee } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { isScheduledWorkday } from '@/lib/attendance/schedule';
import { auditLog } from '@/lib/audit/log';
import { requireEmployee } from '@/lib/auth/require-role';
import { prisma } from '@/lib/db/prisma';
import { notifyAdminsInApp } from '@/lib/notifications/in-app-bell';
import { remainingByTypeForEmployee } from './balance';
import { HOLIDAY_SCOPE_SELECT, holidayDatesForBranch } from './holiday-scope';
import { getLeaveConfig } from './leave-config';
import { isShortNotice } from './notice';
import { overQuotaMinutesFor } from './over-quota';
import { type LeaveUnit, segmentFor, segmentsOverlap, standardDayMinutes } from './units';
import { loadWorkDows } from './work-dows';
import { parseInputDate, workingDaysIn } from './working-days';

/** Display name for bell notifications. Prefers nickname when present so
 *  admins recognize "ไก่" faster than "ปรีชา สมศักดิ์". Falls back to
 *  full name for newly-onboarded employees who haven't set a nickname. */
function employeeDisplayName(e: Pick<Employee, 'firstName' | 'lastName' | 'nickname'>): string {
  if (e.nickname && e.nickname.trim().length > 0) return e.nickname;
  return `${e.firstName} ${e.lastName}`.trim();
}

export type SubmitLeaveResult =
  | { ok: true; id: string }
  | {
      ok: false;
      code:
        | 'forbidden'
        | 'bad-dates'
        | 'past-date'
        | 'short-notice'
        | 'too-far-future'
        | 'bad-leave-type'
        | 'bad-unit'
        | 'bad-segment'
        | 'overlap'
        | 'over-quota-block'
        | 'short-reason'
        | 'bad-attachment-path'
        | 'db-error';
      message: string;
    };

export type CancelLeaveResult =
  | { ok: true }
  | { ok: false; code: 'forbidden' | 'not-found' | 'not-cancellable'; message: string };

type SubmitInput = {
  leaveTypeId: string;
  /** YYYY-MM-DD (from `<input type=date>`). */
  startDate: string;
  /** YYYY-MM-DD (inclusive). */
  endDate: string;
  reason: string;
  /** Storage key for an optional medical certificate / supporting doc.
   *  Path must match `{authUserId}/leave-medical-certs/...` — Storage
   *  RLS enforces this at upload time; we re-check server-side here. */
  attachmentKey?: string | null;
  /** Granularity. Defaults to FullDay when omitted (back-compat). The
   *  `LeaveUnit` string union from ./units shares the Prisma enum's literal
   *  values, so it's assignable to prisma.leaveRequest.create({ data: { unit } }). */
  unit?: LeaveUnit;
  /** "HH:MM" — required for Hourly; ignored for halves (derived). */
  startTime?: string | null;
  endTime?: string | null;
};

const MAX_FUTURE_DAYS = 365;
/** How far back a worker may self-file leave. Older requires admin on-behalf. */
const MAX_BACKDATE_DAYS = 7;
const MIN_REASON_LENGTH = 4;

function todayUtcMidnight(): Date {
  const ymd = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  return new Date(`${ymd}T00:00:00.000Z`);
}

export async function submitLeaveRequest(input: SubmitInput): Promise<SubmitLeaveResult> {
  const { user, employee, authUserId } = await requireEmployee();
  // Worker-facing messages are localized to the requester's locale (resolved
  // from the NEXT_LOCALE cookie). `code` stays the stable machine-readable
  // discriminant; `message` is the already-translated string the form shows.
  const t = await getTranslations('leave');
  if (employee.archivedAt || employee.status === 'Archived') {
    return { ok: false, code: 'forbidden', message: t('errors.employeeArchived') };
  }

  const reason = input.reason.trim();
  if (reason.length < MIN_REASON_LENGTH) {
    return {
      ok: false,
      code: 'short-reason',
      message: t('errors.shortReason', { min: MIN_REASON_LENGTH }),
    };
  }

  const start = parseInputDate(input.startDate);
  const end = parseInputDate(input.endDate);
  if (!start || !end) {
    return { ok: false, code: 'bad-dates', message: t('errors.badDateFormat') };
  }
  if (end.getTime() < start.getTime()) {
    return { ok: false, code: 'bad-dates', message: t('errors.endBeforeStart') };
  }

  const today = todayUtcMidnight();
  const earliestStart = new Date(today.getTime() - MAX_BACKDATE_DAYS * 86_400_000);
  if (start.getTime() < earliestStart.getTime()) {
    return {
      ok: false,
      code: 'past-date',
      message: t('errors.pastDate', { days: MAX_BACKDATE_DAYS }),
    };
  }
  const maxFuture = new Date(today.getTime() + MAX_FUTURE_DAYS * 86_400_000);
  if (end.getTime() > maxFuture.getTime()) {
    return {
      ok: false,
      code: 'too-far-future',
      message: t('errors.tooFarFuture'),
    };
  }

  // Check leave type validity.
  const lt = await prisma.leaveType.findUnique({
    where: { id: input.leaveTypeId },
    select: {
      id: true,
      name: true,
      archivedAt: true,
      allowFullDay: true,
      allowHalfDay: true,
      allowHourly: true,
      overQuotaPolicy: true,
      minNoticeDays: true,
    },
  });
  if (!lt || lt.archivedAt) {
    return { ok: false, code: 'bad-leave-type', message: t('errors.badLeaveType') };
  }
  const ymd = (d: Date) => d.toISOString().slice(0, 10);
  if (isShortNotice(ymd(start), ymd(today), lt.minNoticeDays)) {
    return {
      ok: false,
      code: 'short-notice',
      message: t('errors.shortNotice', { days: lt.minNoticeDays ?? 0 }),
    };
  }

  const unit: LeaveUnit = input.unit ?? 'FullDay';
  const allowed =
    (unit === 'FullDay' && lt.allowFullDay) ||
    ((unit === 'HalfMorning' || unit === 'HalfAfternoon') && lt.allowHalfDay) ||
    (unit === 'Hourly' && lt.allowHourly);
  if (!allowed) {
    return { ok: false, code: 'bad-unit', message: t('errors.badUnit') };
  }

  // Partial units are single-date and must fall on a day this employee works.
  // (Holidays are caught authoritatively at approval, where the Holiday table
  // is consulted — see admin.ts targetDates guard.)
  const workDows = await loadWorkDows(employee.workScheduleId);
  const isPartial = unit !== 'FullDay';
  if (isPartial) {
    if (start.getTime() !== end.getTime()) {
      return { ok: false, code: 'bad-segment', message: t('errors.partialSingleDay') };
    }
    if (!isScheduledWorkday(workDows, start.getUTCDay(), false)) {
      return { ok: false, code: 'bad-segment', message: t('errors.partialClosedDay') };
    }
  }

  const cfg = await getLeaveConfig();
  const segment = segmentFor(unit, cfg, input.startTime, input.endTime);
  if (!segment) {
    return { ok: false, code: 'bad-segment', message: t('errors.badSegment') };
  }

  // Overlap: pull every Pending/Approved request that intersects our date
  // range, then reject only when the day actually conflicts. Two PARTIAL
  // leaves on a shared date are allowed if their time segments are disjoint.
  const overlaps = await prisma.leaveRequest.findMany({
    where: {
      employeeId: employee.id,
      status: { in: ['Pending', 'Approved'] },
      deletedAt: null,
      // Standard range-overlap formula: existing.start ≤ ours.end AND
      // existing.end ≥ ours.start.
      startDate: { lte: end },
      endDate: { gte: start },
    },
    select: { unit: true, startTime: true, endTime: true },
  });
  const conflict = overlaps.some((o) => {
    // Either side full-day (or multi-day) → whole-day occupancy → conflict.
    if (unit === 'FullDay' || o.unit === 'FullDay') return true;
    // Both partial + single-date: conflict only if the time segments overlap.
    return segmentsOverlap(segment.startTime, segment.endTime, o.startTime, o.endTime);
  });
  if (conflict) {
    return { ok: false, code: 'overlap', message: t('errors.overlap') };
  }

  // ── Over-quota BLOCK enforcement (mirrors the approval guard) ──────────
  // Block-policy types (e.g. พักร้อน) must NOT exceed the remaining entitlement.
  // Reject up-front instead of letting an over-quota request sit Pending only
  // to be blocked at approval. DeductPay types fall through — they're allowed
  // to exceed and the over-quota becomes a salary deduction frozen at approval.
  // chargedMinutes counts working days exactly as approval will — this
  // employee's scheduled days, minus company
  // holidays plus this employee's home-branch closures (holiday-scope.ts) —
  // and the worker form previews the same set, so the verdict matches what the
  // worker saw. Ignoring holidays here would refuse a valid request that spans
  // one.
  if (lt.overQuotaPolicy === 'Block') {
    const year = start.getUTCFullYear();
    const holidays =
      unit === 'FullDay'
        ? await prisma.holiday.findMany({
            where: {
              archivedAt: null,
              // A day earlier so a Sunday holiday's Monday substitute counts.
              date: { gte: new Date(start.getTime() - 86_400_000), lte: end },
            },
            select: HOLIDAY_SCOPE_SELECT,
          })
        : [];
    const chargedMinutes =
      unit === 'FullDay'
        ? workingDaysIn({
            startDate: start,
            endDate: end,
            holidays: holidayDatesForBranch(holidays, employee.branchId),
            workDows,
          }).length * standardDayMinutes(cfg)
        : segment.minutes;
    const remaining = (await remainingByTypeForEmployee(employee.id, year))[lt.id] ?? null;
    if (overQuotaMinutesFor(chargedMinutes, remaining) > 0) {
      return { ok: false, code: 'over-quota-block', message: t('new.exceedsBlock') };
    }
  }

  const headerList = await headers();
  const ip =
    headerList.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    headerList.get('x-real-ip') ??
    undefined;
  const userAgent = headerList.get('user-agent') ?? undefined;

  try {
    // Validate the optional attachment storage key shape. The Storage
    // RLS already enforces that the employee can only upload to their
    // own folder; this server-side recheck catches a misbehaving
    // client claiming a key in someone else's folder.
    const attachmentKey = input.attachmentKey?.trim() || null;
    if (attachmentKey && !attachmentKey.startsWith(`${authUserId}/leave-medical-certs/`)) {
      return {
        ok: false,
        code: 'bad-attachment-path',
        message: t('errors.badAttachment'),
      };
    }

    const created = await prisma.leaveRequest.create({
      data: {
        employeeId: employee.id,
        leaveTypeId: lt.id,
        startDate: start,
        endDate: end,
        reason,
        status: 'Pending',
        attachmentUrl: attachmentKey,
        unit,
        startTime: segment.startTime,
        endTime: segment.endTime,
      },
      select: { id: true },
    });

    auditLog({
      actorId: user.id,
      action: 'leave.submit',
      entityType: 'LeaveRequest',
      entityId: created.id,
      after: {
        leaveTypeId: lt.id,
        startDate: input.startDate,
        endDate: input.endDate,
        reason,
        attachmentKey: attachmentKey ?? null,
      },
      metadata: { ip, userAgent, source: 'liff' },
    });

    // Fan-out in-app bell to all active Admin/Superadmin. Fire-and-forget; if
    // this throws inside notifyAdminsInApp it's logged but doesn't fail
    // the submission — the employee shouldn't see "ระบบขัดข้อง" because
    // a notification write hiccuped.
    void notifyAdminsInApp({
      kind: 'leave.submitted',
      leaveRequestId: created.id,
      employeeName: employeeDisplayName(employee),
      leaveTypeName: lt.name,
      startDate: input.startDate,
      endDate: input.endDate,
    });
    // Admin LINE push removed — admins now learn about this via the 08:30
    // daily digest (see admin-daily-digest.ts) instead of a per-event push.

    revalidatePath('/liff/leave');
    return { ok: true, id: created.id };
  } catch (err) {
    console.error('[submitLeaveRequest] failed', err);
    return { ok: false, code: 'db-error', message: t('errors.dbError') };
  }
}

export async function cancelLeaveRequest(leaveRequestId: string): Promise<CancelLeaveResult> {
  const { user, employee } = await requireEmployee();
  const t = await getTranslations('leave');

  const row = await prisma.leaveRequest.findUnique({
    where: { id: leaveRequestId },
    select: { id: true, employeeId: true, status: true },
  });
  if (!row) {
    return { ok: false, code: 'not-found', message: t('errors.notFound') };
  }
  if (row.employeeId !== employee.id) {
    // Authorisation: only the request owner can cancel their own request.
    // Admins use a different action (reject) from /admin/leave.
    return { ok: false, code: 'forbidden', message: t('errors.notOwner') };
  }
  if (row.status !== 'Pending') {
    return {
      ok: false,
      code: 'not-cancellable',
      message: t('errors.notCancellable'),
    };
  }

  try {
    await prisma.leaveRequest.update({
      where: { id: row.id },
      data: { status: 'Cancelled' },
    });
    auditLog({
      actorId: user.id,
      action: 'leave.cancel',
      entityType: 'LeaveRequest',
      entityId: row.id,
      before: { status: 'Pending' },
      after: { status: 'Cancelled' },
      metadata: { source: 'liff' },
    });
    revalidatePath('/liff/leave');
    return { ok: true };
  } catch (err) {
    console.error('[cancelLeaveRequest] failed', err);
    return { ok: false, code: 'forbidden', message: t('errors.dbError') };
  }
}
