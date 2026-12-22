import { useTranslations } from 'next-intl';

/**
 * The owner's "กำหนดจ่ายเงิน" poster, as text rather than a picture so it
 * follows the reader's language, theme and font size. The dates are company
 * policy, not settings: a change of policy is a change to these messages.
 */
export function PaydayNotice() {
  const t = useTranslations('advance.payday');
  return (
    <section
      aria-labelledby="payday-title"
      className="mt-6 rounded-2xl border border-line bg-surface p-5"
    >
      <h2 id="payday-title" className="text-lg font-semibold text-ink-1">
        {t('title')}
      </h2>
      <p className="mt-0.5 text-xs text-ink-3">
        {t('since')} · {t('time')}
      </p>

      <dl className="mt-4 grid grid-cols-[3fr_2fr] gap-3">
        <div className="rounded-xl bg-surface-muted p-3">
          <dt className="text-xs font-medium text-ink-2">{t('advanceLabel')}</dt>
          <dd className="mt-1">
            <span className="block text-lg font-semibold text-ink-1">{t('advanceDays')}</span>
            <span className="text-xs text-ink-3">{t('everyMonth')}</span>
          </dd>
        </div>
        <div className="rounded-xl bg-surface-muted p-3">
          <dt className="text-xs font-medium text-ink-2">{t('salaryLabel')}</dt>
          <dd className="mt-1">
            <span className="block text-lg font-semibold text-ink-1">{t('salaryDay')}</span>
            <span className="text-xs text-ink-3">{t('everyMonth')}</span>
          </dd>
        </div>
      </dl>

      <p className="mt-3 text-sm text-ink-2">
        <strong>{t('newStaffLabel')}</strong> {t('newStaff')}
      </p>
      <p className="mt-2 text-xs text-ink-3">{t('closing')}</p>
    </section>
  );
}
