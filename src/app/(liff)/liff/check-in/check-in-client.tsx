'use client';

/**
 * Daily check-in widget — the Phase-1 LIFF home.
 *
 * State machine the button cycles through:
 *
 *   ╭────────────╮  tap  ╭──────────────╮ ok ╭────────────╮ ok ╭────────────╮
 *   │ idle       │ ───→  │ capturing-   │ →  │ locating   │ →  │ uploading  │
 *   │ "เช็คอิน"  │       │ selfie *     │    │            │    │ +submitting│
 *   ╰─────┬──────╯       ╰──────┬───────╯    ╰─────┬──────╯    ╰──────┬─────╯
 *         │                     │ cancel           │ deny/timeout    │ ok
 *         │                     ↓                  ↓                 ↓
 *         │               (back to idle)     ╭────────────╮    ╭─────────────╮
 *         │                                  │ gps-error  │    │ done        │
 *         │                                  ╰────────────╯    │ Confirmed/  │
 *         │                                                    │ Disputed    │
 *         │                                                    ╰─────────────╯
 *         │
 *         │ Check-out is a second, always-visible button: same flow but no
 *         │ GPS / selfie. Which of the two is big: check-in-buttons.ts.
 *
 *   * The capturing-selfie phase is skipped entirely when selfieRequired=false.
 *     When required, the SelfieStep overlay handles capture → preview → confirm,
 *     then we proceed to GPS + upload + submit.
 *
 * Why no LIFF SDK init here:
 *   - By the time the user lands on /liff/check-in, the LIFF→Supabase
 *     handshake has already happened (in /liff/pair) and the proxy enforces
 *     a session. We just trust the cookie. If the cookie expired silently,
 *     calling the server action returns `forbidden` and we surface a
 *     "re-open in LINE" hint.
 */

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { type CheckInState, submitCheckIn, submitCheckOut } from '@/lib/attendance/check-in';
import { bangkokHourOf, checkInButtons } from '@/lib/attendance/check-in-buttons';
import type { SelfieCapture } from '@/lib/attendance/selfie-provenance';
import type { Locale } from '@/lib/i18n/config';
import { formatTime } from '@/lib/i18n/format';
import { compressToJpeg, uploadSelfie } from '@/lib/storage/upload-selfie';
import { createClient } from '@/lib/supabase/browser';
import { SelfieStep } from './selfie-step';

type Phase =
  | { kind: 'idle' }
  | { kind: 'capturing-selfie' }
  | { kind: 'uploading-selfie' }
  | { kind: 'locating' }
  | { kind: 'submitting' }
  | { kind: 'success'; outcome: 'Confirmed' | 'Disputed'; message: string }
  | { kind: 'error'; message: string };

type Branch = { id: string; name: string };

type Props = {
  employeeFirstName: string;
  employeeLastName: string;
  branches: readonly Branch[];
  /** Server-computed: ANY assigned branch has requireSelfie=true. */
  selfieRequired: boolean;
  /**
   * Server-computed: ANY assigned branch has requireCheckOut=true.
   * When false, check-out is labelled optional and the day already counts as
   * done after check-in.
   */
  checkOutRequired: boolean;
  initialState: CheckInState;
  dateLine: string;
  /** Hour in Bangkok at render time, 0–23. */
  initialHour: number;
};

const GEO_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  timeout: 8_000,
  maximumAge: 0,
};

async function getPosition(): Promise<GeolocationPosition> {
  if (!('geolocation' in navigator)) {
    throw new Error('GPS_NOT_SUPPORTED');
  }
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, GEO_OPTIONS);
  });
}

export default function CheckInClient({
  employeeFirstName,
  employeeLastName,
  branches,
  selfieRequired,
  checkOutRequired,
  initialState,
  dateLine,
  initialHour,
}: Props) {
  const t = useTranslations('checkin');
  const locale = useLocale() as Locale;
  const [state, setStateLocal] = useState<CheckInState>(initialState);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [hour, setHour] = useState(initialHour);
  const [confirmingOut, setConfirmingOut] = useState(false);

  // LINE keeps the page alive in the background: opened in the morning, it must
  // still lead with check-out when the employee comes back to it at night.
  useEffect(() => {
    const tick = () => setHour(bangkokHourOf(new Date()));
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  function geoErrorMessage(err: GeolocationPositionError): string {
    switch (err.code) {
      case err.PERMISSION_DENIED:
        return t('error.geoPermissionDenied');
      case err.POSITION_UNAVAILABLE:
        return t('error.geoPositionUnavailable');
      case err.TIMEOUT:
        return t('error.geoTimeout');
      default:
        return t('error.geoGeneric');
    }
  }

  /**
   * Core check-in pipeline (after any selfie capture is complete).
   * Either `selfieFile=null` (no selfie required) or a captured File
   * (compress + upload before submitting). `selfieCapture` is only
   * meaningful when `selfieFile` is set.
   */
  async function runCheckIn(selfieFile: File | null, selfieCapture?: SelfieCapture) {
    try {
      let selfieKey: string | null = null;

      if (selfieFile) {
        setPhase({ kind: 'uploading-selfie' });
        const supabase = createClient();
        const { data: authData } = await supabase.auth.getUser();
        if (!authData.user) {
          setPhase({
            kind: 'error',
            message: t('error.sessionExpired'),
          });
          return;
        }
        const compressed = await compressToJpeg(selfieFile);
        const uploadResult = await uploadSelfie(supabase, compressed, authData.user.id);
        selfieKey = uploadResult.key;
      }

      setPhase({ kind: 'locating' });
      const pos = await getPosition();

      setPhase({ kind: 'submitting' });
      const result = await submitCheckIn({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        selfieKey,
        selfieCapture,
      });
      if (result.ok) {
        setStateLocal(result.state);
        setPhase({ kind: 'success', outcome: result.outcome, message: result.message });
      } else {
        setPhase({ kind: 'error', message: result.message });
      }
    } catch (err) {
      // Narrow the various error shapes — GeolocationPositionError from
      // the Web API, our own SelfieUploadError object shape, generic
      // Error fallback.
      let message = t('error.generic');
      if (err instanceof GeolocationPositionError) {
        message = geoErrorMessage(err);
      } else if (err instanceof Error && err.message === 'GPS_NOT_SUPPORTED') {
        message = t('error.gpsNotSupported');
      } else if (typeof err === 'object' && err !== null && 'kind' in err) {
        // Shape from upload-selfie.ts
        const e = err as { kind: string; message?: string };
        message =
          e.kind === 'decode-failed'
            ? t('error.decodeFailed')
            : e.kind === 'upload-failed'
              ? t('error.uploadFailed', { detail: e.message ?? '' })
              : e.kind === 'too-large-after-compress'
                ? t('error.imageTooLarge')
                : t('error.generic');
      } else if (err instanceof Error) {
        message = err.message;
      }
      setPhase({ kind: 'error', message });
    }
  }

  /**
   * Top-level check-in handler. Branches based on whether a selfie is
   * required: if so, open the capture overlay first and resume in
   * `onSelfieConfirmed`. Otherwise, go straight to GPS + submit.
   */
  function onCheckIn() {
    if (selfieRequired) {
      setPhase({ kind: 'capturing-selfie' });
    } else {
      void runCheckIn(null);
    }
  }

  function onSelfieConfirmed(file: File, capture: SelfieCapture) {
    // Returning to idle visually + then running the pipeline. We don't
    // want the selfie overlay rendered while uploading / locating.
    void runCheckIn(file, capture);
  }

  function onSelfieCancelled() {
    setPhase({ kind: 'idle' });
  }

  async function onCheckOut() {
    setConfirmingOut(false);
    try {
      setPhase({ kind: 'submitting' });
      const result = await submitCheckOut();
      if (result.ok) {
        setStateLocal(result.state);
        setPhase({ kind: 'success', outcome: 'Confirmed', message: result.message });
      } else {
        setPhase({ kind: 'error', message: result.message });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t('error.generic');
      setPhase({ kind: 'error', message });
    }
  }

  const buttons = checkInButtons({
    hasCheckedIn: state.hasCheckedIn,
    hasCheckedOut: state.hasCheckedOut,
    bangkokHour: hour,
  });
  // Without a check-out requirement the day already counts at check-in; the row
  // is closed by the 22:00 cron if they never tap check-out.
  const dayDone = state.hasCheckedOut || (state.hasCheckedIn && !checkOutRequired);
  const clockedInAt = state.clockInAt ? formatTime(new Date(state.clockInAt), locale) : '';

  const isBusy =
    phase.kind === 'capturing-selfie' ||
    phase.kind === 'uploading-selfie' ||
    phase.kind === 'locating' ||
    phase.kind === 'submitting';

  return (
    <>
      {/* Selfie capture overlay — fullscreen modal when active. The
          main content below stays mounted so phase transitions don't
          reset scroll position when the overlay closes. */}
      {phase.kind === 'capturing-selfie' && (
        <SelfieStep onConfirm={onSelfieConfirmed} onCancel={onSelfieCancelled} />
      )}

      <main className="mx-auto max-w-md px-4 pt-8 pb-12">
        {/* Greeting */}
        <div className="space-y-1">
          <p className="text-sm text-ink-3">{dateLine}</p>
          <h1 className="text-2xl font-semibold text-ink-1">
            {t('greeting', { firstName: employeeFirstName, lastName: employeeLastName })}
          </h1>
        </div>

        {/* Today's status card */}
        <section className="mt-6 rounded-2xl border border-line bg-surface p-6">
          <h2 className="text-xs font-medium uppercase tracking-wide text-ink-3">
            {t('status.heading')}
          </h2>
          <div className="mt-3 space-y-2 text-sm">
            <StatusRow
              label={t('status.checkIn')}
              value={
                state.clockInAt
                  ? `${formatTime(new Date(state.clockInAt), locale)}${state.branchName ? ` • ${state.branchName}` : ''}`
                  : t('status.notCheckedIn')
              }
              tone={state.clockInAt ? 'on' : 'off'}
              badge={state.checkInStatus === 'Disputed' ? t('status.disputed') : null}
            />
            <StatusRow
              label={t('status.checkOut')}
              value={state.hasCheckedOut ? t('status.checkedOut') : '—'}
              tone={state.hasCheckedOut ? 'on' : 'off'}
              badge={null}
            />
          </div>
        </section>

        {/* Primary action */}
        <section className="mt-6">
          {dayDone && (
            <div className="mb-3 rounded-xl border border-green-200 bg-green-50 px-4 py-4 text-center text-sm text-green-800">
              {t('done')}
            </div>
          )}

          <div className="space-y-3">
            {buttons.checkIn === 'big' ? (
              <ActionButton
                size="big"
                label={isBusy ? '...' : t('button.checkIn')}
                onClick={onCheckIn}
                disabled={isBusy}
              />
            ) : (
              <DoneRow label={t('button.checkedInAt', { time: clockedInAt })} />
            )}

            {buttons.checkOut === 'done' ? (
              <DoneRow label={t('status.checkedOut')} />
            ) : confirmingOut && buttons.checkOut === 'small' ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-center">
                <p className="text-sm font-medium text-amber-900">{t('confirmOut.question')}</p>
                <p className="mt-1 text-xs text-amber-800">{t('confirmOut.detail')}</p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <ActionButton
                    size="small"
                    label={t('confirmOut.no')}
                    onClick={() => setConfirmingOut(false)}
                    disabled={isBusy}
                  />
                  <ActionButton
                    size="small"
                    label={t('confirmOut.yes')}
                    onClick={onCheckOut}
                    disabled={isBusy}
                  />
                </div>
              </div>
            ) : (
              <ActionButton
                size={buttons.checkOut === 'big' && checkOutRequired ? 'big' : 'small'}
                label={
                  isBusy && buttons.checkOut === 'big'
                    ? '...'
                    : t(checkOutRequired ? 'button.checkOut' : 'button.checkOutOptional')
                }
                onClick={buttons.checkOut === 'big' ? onCheckOut : () => setConfirmingOut(true)}
                disabled={isBusy || buttons.checkOut === 'locked'}
              />
            )}
          </div>

          {/* Live phase feedback under the button */}
          <div className="mt-3 min-h-[1.5rem] text-center text-xs text-ink-3">
            {phase.kind === 'uploading-selfie' && t('phase.uploadingSelfie')}
            {phase.kind === 'locating' && t('phase.locating')}
            {phase.kind === 'submitting' && t('phase.submitting')}
            {phase.kind === 'success' && (
              <span className={phase.outcome === 'Confirmed' ? 'text-green-700' : 'text-amber-700'}>
                {phase.message}
              </span>
            )}
            {phase.kind === 'error' && <span className="text-red-700">{phase.message}</span>}
          </div>
        </section>

        {/* Quick actions — 5-tile 2-col grid; Summary sits last so the
            existing 4 tiles' muscle memory stays put. */}
        <section className="mt-6 grid grid-cols-2 gap-2.5">
          <a
            href="/liff/leave"
            className="rounded-xl border border-line bg-surface px-3 py-3 text-center text-sm font-medium text-ink-2 transition hover:border-primary-200 hover:text-primary-700"
          >
            {t('quickAction.leave')}
          </a>
          <a
            href="/liff/advance"
            className="rounded-xl border border-line bg-surface px-3 py-3 text-center text-sm font-medium text-ink-2 transition hover:border-primary-200 hover:text-primary-700"
          >
            {t('quickAction.advance')}
          </a>
          <a
            href="/liff/calendar"
            className="rounded-xl border border-line bg-surface px-3 py-3 text-center text-sm font-medium text-ink-2 transition hover:border-primary-200 hover:text-primary-700"
          >
            {t('quickAction.calendar')}
          </a>
          <a
            href="/liff/profile"
            className="rounded-xl border border-line bg-surface px-3 py-3 text-center text-sm font-medium text-ink-2 transition hover:border-primary-200 hover:text-primary-700"
          >
            {t('quickAction.profile')}
          </a>
          <a
            href="/liff/summary"
            className="rounded-xl border border-line bg-surface px-3 py-3 text-center text-sm font-medium text-ink-2 transition hover:border-primary-200 hover:text-primary-700"
          >
            {t('quickAction.summary')}
          </a>
        </section>

        {/* Assigned branches list (helps employee orient themselves) */}
        {branches.length > 0 && (
          <section className="mt-8">
            <h2 className="text-xs font-medium uppercase tracking-wide text-ink-3">
              {t('branches.heading')}
            </h2>
            <ul className="mt-2 space-y-1 text-sm text-ink-2">
              {branches.map((b) => (
                <li key={b.id} className="rounded-md bg-surface-muted px-3 py-2">
                  {b.name}
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </>
  );
}

function StatusRow({
  label,
  value,
  tone,
  badge,
}: {
  label: string;
  value: string;
  tone: 'on' | 'off';
  badge: string | null;
}) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-ink-3">{label}</span>
      <span className="flex items-center gap-2 text-right">
        <span className={tone === 'on' ? 'font-medium text-ink-1' : 'text-ink-4'}>{value}</span>
        {badge && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
            {badge}
          </span>
        )}
      </span>
    </div>
  );
}

function ActionButton({
  label,
  onClick,
  disabled,
  size,
}: {
  label: string;
  onClick: () => void;
  disabled: boolean;
  size: 'big' | 'small';
}) {
  const cls =
    size === 'big'
      ? 'rounded-2xl bg-brand-solid px-5 py-8 text-xl font-semibold text-white hover:bg-brand-solid-hover'
      : 'rounded-xl border border-line-strong bg-surface px-4 py-3 text-sm font-medium text-ink-2 hover:bg-surface-hover';
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`w-full transition disabled:cursor-not-allowed disabled:opacity-60 ${cls}`}
    >
      {label}
    </button>
  );
}

function DoneRow({ label }: { label: string }) {
  return (
    <p className="rounded-xl bg-surface-muted px-4 py-3 text-center text-sm text-ink-3">
      <span aria-hidden="true">✓ </span>
      {label}
    </p>
  );
}
