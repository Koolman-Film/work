'use client';

/**
 * Cash-advance request form.
 *
 * Mobile-first: numeric keypad on phones via inputMode='decimal', large
 * tap target on submit, ฿ prefix to set expectations.
 *
 * Why we coerce the string to a number client-side rather than letting
 * the server parse:
 *   - The form's "valid" state (enables/disables submit) depends on a
 *     finite, positive, 2-decimal value. Coercing once at the boundary
 *     keeps that gate honest.
 *   - On submit, we still send the number — the server re-validates
 *     because client trust is zero.
 */

import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { submitCashAdvance } from '@/lib/advance/actions';
import type { AdvanceRequestWindow } from '@/lib/advance/request-window';
import type { Locale } from '@/lib/i18n/config';
import { formatMoney } from '@/lib/i18n/format';
import { PaydayNotice } from './payday-notice';

const QUICK_AMOUNTS = [500, 1_000, 2_000, 5_000];

export function AdvanceNewForm({
  available,
  blackout,
  closedDays,
}: {
  available: number | null;
  /** Requests are closed near the payroll cut-off. Presentation only — the
   *  server action re-checks, because this page can outlive the window. */
  blackout: boolean;
  /** The allowed days, when today is outside them; null when requests are open. */
  closedDays: AdvanceRequestWindow | null;
}) {
  const t = useTranslations('advance');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState<string>(''); // string for input fidelity
  const [error, setError] = useState<string | null>(null);

  const parsed = (() => {
    if (!amount.trim()) return null;
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) return null;
    // Two decimal places max.
    if (Math.round(n * 100) !== n * 100) return null;
    return n;
  })();

  // Over NET cap → hard-block (server enforces the same via advanceBalanceFor +
  // isOverCap). available is already net (gross − SSO − recurring) from the page.
  const overCap = available != null && parsed != null && parsed > available;

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (parsed == null) {
      setError(t('new.error.invalidAmount'));
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await submitCashAdvance({ amount: parsed });
      if (result.ok) {
        router.push(`/liff/advance/${result.id}`);
      } else {
        setError(result.message);
      }
    });
  }

  return (
    <main className="mx-auto max-w-md px-4 pt-8 pb-12">
      <h1 className="text-2xl font-semibold text-ink-1">{t('new.title')}</h1>
      <p className="mt-1 text-sm text-ink-3">{t('new.subtitle')}</p>

      <PaydayNotice />

      <form
        onSubmit={onSubmit}
        className="mt-6 space-y-5 rounded-2xl border border-line bg-surface p-6"
      >
        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <div>
          <label htmlFor="amount" className="mb-1.5 block text-sm font-medium text-ink-2">
            {t('new.field.amount')} <span className="text-red-600">*</span>
          </label>
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-lg font-medium text-ink-4">
              ฿
            </span>
            <input
              id="amount"
              inputMode="decimal"
              autoComplete="off"
              placeholder={t('new.amountPlaceholder')}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
              className="w-full rounded-md border border-line-strong py-3 pr-3 pl-8 text-right text-lg font-semibold tabular-nums focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            />
          </div>
          {/* Over-cap → blocks submission (server enforces it too at submit +
              approval). available is the NET cap (gross − SSO − recurring). */}
          {overCap && available != null && (
            <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {t('new.exceedsCap', { available: formatMoney(available, locale) })}
            </p>
          )}
        </div>

        {/* Quick-amount chips */}
        <div>
          <p className="mb-2 text-xs text-ink-3">{t('new.quickAmounts')}</p>
          <div className="flex flex-wrap gap-2">
            {QUICK_AMOUNTS.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setAmount(n.toString())}
                disabled={pending}
                className="rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-2 hover:bg-surface-hover"
              >
                {formatMoney(n, locale)}
              </button>
            ))}
          </div>
        </div>

        {(closedDays || blackout) && (
          <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {closedDays ? t('errors.outsideDays', closedDays) : t('errors.blackout')}
          </div>
        )}

        <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-ink-2">
          <strong>{t('new.noteLabel')}</strong> {t('new.note')}
        </div>

        <div className="flex items-center justify-between gap-2 pt-2">
          <button
            type="button"
            onClick={() => router.back()}
            disabled={pending}
            className="text-sm text-ink-3 hover:text-ink-2"
          >
            {t('new.cancel')}
          </button>
          <button
            type="submit"
            disabled={pending || parsed == null || overCap || blackout || closedDays != null}
            className="rounded-lg bg-brand-solid px-5 py-2.5 text-sm font-medium text-white transition hover:bg-brand-solid-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending ? t('new.submitting') : t('new.submit')}
          </button>
        </div>
      </form>
    </main>
  );
}
