/**
 * Leave time-unit helper — the single source of truth for converting
 * between minutes, the days+hours hybrid display, and the morning/afternoon
 * half-day windows. Pure (no DB, no time-of-day dependence).
 *
 * Convention: a "full leave day" = standardDayMinutes = morning + afternoon
 * window. Balances/quotas are accounted in standard days, decoupled from an
 * employee's actual shift length.
 */

export type LeaveUnitConfig = {
  morningStart: string; // "HH:MM"
  morningEnd: string;
  afternoonStart: string;
  afternoonEnd: string;
};

/**
 * "HH:MM" → minutes since midnight. Input MUST be a validated "HH:MM" string
 * (callers validate upstream — LeaveConfig columns + the leave-config action's
 * regex, and `<input type=time>`). Malformed input yields NaN by design; this
 * helper does not guard, to stay pure and cheap.
 */
export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

/** Minutes between two "HH:MM" times (end − start). */
export function windowMinutes(start: string, end: string): number {
  return minutesOf(end) - minutesOf(start);
}

export function morningMinutes(cfg: LeaveUnitConfig): number {
  return windowMinutes(cfg.morningStart, cfg.morningEnd);
}

export function afternoonMinutes(cfg: LeaveUnitConfig): number {
  return windowMinutes(cfg.afternoonStart, cfg.afternoonEnd);
}

/** A full leave day in minutes = morning window + afternoon window. */
export function standardDayMinutes(cfg: LeaveUnitConfig): number {
  return morningMinutes(cfg) + afternoonMinutes(cfg);
}

/** Minutes split into days+hours+minutes, using the standard day as the "day" size. */
export type DurationParts = { days: number; hours: number; mins: number };

/**
 * Split minutes into the days+hours+minutes hybrid, using the standard
 * day as the "day" size. Examples (420/day): 600 → {days:1, hours:3, mins:0}.
 *
 * @param minutes Non-negative integer count of minutes.
 */
export function splitDaysHours(minutes: number, cfg: LeaveUnitConfig): DurationParts {
  const perDay = standardDayMinutes(cfg);
  const days = Math.floor(minutes / perDay);
  const rem = minutes - days * perDay;
  const hours = Math.floor(rem / 60);
  const mins = rem - hours * 60;
  return { days, hours, mins };
}

/** Per-unit label renderers, e.g. {day: n => `${n} days`}. Lets callers plug
 *  in next-intl `t('day', {n})` so the units follow the viewer's locale. */
export type DurationUnitLabels = {
  day: (n: number) => string;
  hour: (n: number) => string;
  min: (n: number) => string;
};

/** Render duration parts with caller-supplied unit labels ("1 วัน 3 ชม." / "1 day 3 hr"). */
export function formatDurationParts(parts: DurationParts, labels: DurationUnitLabels): string {
  const out: string[] = [];
  if (parts.days > 0) out.push(labels.day(parts.days));
  if (parts.hours > 0) out.push(labels.hour(parts.hours));
  if (parts.mins > 0) out.push(labels.min(parts.mins));
  if (out.length === 0) return labels.hour(0);
  return out.join(' ');
}

const THAI_UNIT_LABELS: DurationUnitLabels = {
  day: (n) => `${n} วัน`,
  hour: (n) => `${n} ชม.`,
  min: (n) => `${n} น.`,
};

/**
 * Render minutes as the Thai days+hours+minutes hybrid, using the standard
 * day as the "day" size. Examples (420/day): 600 → "1 วัน 3 ชม.".
 *
 * Thai-only — for the admin UI, which is intentionally untranslated.
 * Worker-facing surfaces use splitDaysHours + formatDurationParts with
 * locale-aware labels instead.
 *
 * A negative count (an overdrawn balance) gets a leading minus. Splitting it
 * directly would round the days down and print a positive remainder: 4 hours
 * over came out as "3 ชม." left.
 */
export function formatDaysHours(minutes: number, cfg: LeaveUnitConfig): string {
  if (minutes < 0) return `-${formatDaysHours(-minutes, cfg)}`;
  return formatDurationParts(splitDaysHours(minutes, cfg), THAI_UNIT_LABELS);
}

// ── Entitlement-adjustment unit conversion (the editor's วัน/ชม. toggle) ──────
// The adjustment is stored in minutes; the admin may enter it in either วัน
// (× the standard day) or ชม. (× 60). These pure helpers back both the server
// action's parse and the client cell's lossless unit toggle. `std` is the
// standard-day length in minutes (standardDayMinutes) — passed in, never
// assumed, so a 7h or 8h day both work.

export type AdjustmentUnit = 'day' | 'hour';

/** A day/hour adjustment value → stored minutes (rounded to the nearest min). */
export function adjustmentToMinutes(value: number, unit: AdjustmentUnit, std: number): number {
  return Math.round(value * (unit === 'hour' ? 60 : std));
}

/** Stored minutes → the value in the requested unit (exact; may be fractional). */
export function minutesInUnit(minutes: number, unit: AdjustmentUnit, std: number): number {
  return minutes / (unit === 'hour' ? 60 : std);
}

/**
 * Pick the unit to display a stored adjustment in: วัน for a whole/half-day
 * value (a multiple of ½ standard day, so every existing day-entered adjustment
 * is unchanged), else ชม. for finer, hour-precision values. `(2·minutes) % std`
 * is 0 exactly when minutes/std is a multiple of 0.5, independent of day parity.
 */
export function adjustmentDisplay(
  minutes: number,
  std: number,
): { value: number; unit: AdjustmentUnit } {
  const unit: AdjustmentUnit = (2 * minutes) % std === 0 ? 'day' : 'hour';
  return { value: minutesInUnit(minutes, unit, std), unit };
}

export type LeaveUnit = 'FullDay' | 'HalfMorning' | 'HalfAfternoon' | 'Hourly';

export type LeaveSegment = {
  startTime: string | null; // null for FullDay
  endTime: string | null;
  minutes: number; // per-day minutes this unit charges
};

/**
 * Resolve a leave unit to a concrete time segment + per-day minutes.
 * Halves use the config windows; Hourly uses caller times (must be a valid
 * start < end); FullDay has null times and one standard day of minutes.
 * Returns null when the inputs are invalid (e.g. hourly with end ≤ start).
 */
export function segmentFor(
  unit: LeaveUnit,
  cfg: LeaveUnitConfig,
  startTime?: string | null,
  endTime?: string | null,
): LeaveSegment | null {
  switch (unit) {
    case 'FullDay':
      return { startTime: null, endTime: null, minutes: standardDayMinutes(cfg) };
    case 'HalfMorning':
      return { startTime: cfg.morningStart, endTime: cfg.morningEnd, minutes: morningMinutes(cfg) };
    case 'HalfAfternoon':
      return {
        startTime: cfg.afternoonStart,
        endTime: cfg.afternoonEnd,
        minutes: afternoonMinutes(cfg),
      };
    case 'Hourly': {
      if (!startTime || !endTime) return null;
      const mins = windowMinutes(startTime, endTime);
      if (mins <= 0) return null;
      return { startTime, endTime, minutes: mins };
    }
  }
}

/**
 * Human label for what a leave request will actually charge, matching the
 * worker-side estimate and the approval notification: FullDay multi-day →
 * "3 วัน", half-afternoon → "5 ชม.", hourly → "2 ชม. 30 น.". Partial units
 * occupy a single date, so workingDays is 0 or 1 for them. Falls back to the
 * plain working-day count when the stored times are invalid.
 */
export function leaveDurationLabel(
  unit: LeaveUnit,
  workingDays: number,
  cfg: LeaveUnitConfig,
  startTime?: string | null,
  endTime?: string | null,
): string {
  const seg = segmentFor(unit, cfg, startTime, endTime);
  if (!seg) return `${workingDays} วัน`;
  return formatDaysHours(seg.minutes * workingDays, cfg);
}

export type LeaveUnitLabels = {
  HalfMorning: string;
  HalfAfternoon: string;
  Hourly: string;
};

/**
 * The " · ครึ่งบ่าย" / " · 09:00–10:30" suffix that tells a partial-day leave
 * apart from a full-day one, or "" for FullDay.
 *
 * Exists because three surfaces rendered a leave as "type • date range" and
 * nothing else, so a half-afternoon request was byte-identical to a whole day
 * off: the employee's own /liff/leave/[id], the admin LIFF inbox, and the admin
 * dashboard's pending list. Two private copies of this logic already existed
 * when the third was needed, so it lives here now.
 *
 * The admin.leave-submitted LINE push omits the duration too, but has had no
 * producer since the per-event fan-out became the 08:30 digest (events.ts), so
 * it is deliberately left alone rather than fixed blind.
 *
 * Takes resolved labels rather than a translator, same as `formatDurationParts`
 * — this module is pure, and the admin UI is deliberately untranslated while
 * worker-facing surfaces are locale-aware (see `formatDaysHours`).
 *
 * Half-day times come from LeaveConfig rather than from the employee, so the
 * label is shown instead of the window; echoing derived times would add noise
 * and drift the day the config changed. Hourly times ARE the employee's choice,
 * so those are shown, falling back to the unit name if either is missing.
 */
export function partialUnitSuffix(
  unit: LeaveUnit,
  startTime: string | null | undefined,
  endTime: string | null | undefined,
  labels: LeaveUnitLabels,
): string {
  switch (unit) {
    case 'FullDay':
      return '';
    case 'HalfMorning':
      return ` · ${labels.HalfMorning}`;
    case 'HalfAfternoon':
      return ` · ${labels.HalfAfternoon}`;
    case 'Hourly':
      return startTime && endTime ? ` · ${startTime}–${endTime}` : ` · ${labels.Hourly}`;
  }
}

const THAI_UNIT_NAMES: LeaveUnitLabels = {
  HalfMorning: 'ครึ่งเช้า',
  HalfAfternoon: 'ครึ่งบ่าย',
  Hourly: 'รายชั่วโมง',
};

/** Thai-only variant for the untranslated admin UI — mirrors `formatDaysHours`. */
export function partialUnitSuffixTh(
  unit: LeaveUnit,
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): string {
  return partialUnitSuffix(unit, startTime, endTime, THAI_UNIT_NAMES);
}

/**
 * Half-open [start, end) overlap test for two same-date segments. A null
 * start/end means "whole day", which overlaps everything.
 */
export function segmentsOverlap(
  aStart: string | null,
  aEnd: string | null,
  bStart: string | null,
  bEnd: string | null,
): boolean {
  if (aStart == null || aEnd == null || bStart == null || bEnd == null) return true;
  return minutesOf(aStart) < minutesOf(bEnd) && minutesOf(bStart) < minutesOf(aEnd);
}
