'use client';

import { useId, useState } from 'react';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { ReasonSuggestions } from './_reason-options';
import { reasonOptionsFor } from './adjustment-reasons';
import { MAX_LINES } from './adjustment-schema';

type Kind = 'Income' | 'Deduction';

const KINDS = [
  { value: 'Income', label: '+ เพิ่ม', on: 'bg-emerald-600 text-white' },
  { value: 'Deduction', label: '− ลด', on: 'bg-red-600 text-white' },
] as const;

/**
 * The repeatable part of the เงินเพิ่ม/เงินลด forms: kind, reason and amount per
 * line, "add another" and remove. Every line posts all three fields under the
 * same names, so `readLinesForm` can pair them by position.
 */
export function AdjustmentLines({
  suggestions,
  dialogAutofocus,
}: {
  suggestions: ReasonSuggestions;
  dialogAutofocus?: boolean;
}) {
  const baseId = useId();
  const [lines, setLines] = useState<{ uid: number; kind: Kind }[]>([{ uid: 0, kind: 'Income' }]);

  const setKind = (uid: number, kind: Kind) =>
    setLines((all) => all.map((l) => (l.uid === uid ? { ...l, kind } : l)));
  // A new line starts on the previous one's kind: commissions are keyed in runs.
  const add = () =>
    setLines((all) => {
      const last = all[all.length - 1];
      return [...all, { uid: (last?.uid ?? 0) + 1, kind: last?.kind ?? 'Income' }];
    });

  return (
    <div className="space-y-2">
      {lines.map((line, i) => (
        <fieldset
          key={line.uid}
          className="grid grid-cols-[auto_1fr_auto] items-center gap-2 rounded-lg border border-line p-2 sm:grid-cols-[auto_1fr_8rem_auto]"
        >
          <legend className="sr-only">รายการที่ {i + 1}</legend>
          <input type="hidden" name="kind" value={line.kind} />
          <div className="flex overflow-hidden rounded-md border border-line-strong">
            {KINDS.map((k) => (
              <button
                key={k.value}
                type="button"
                aria-pressed={line.kind === k.value}
                onClick={() => setKind(line.uid, k.value)}
                className={cn(
                  'whitespace-nowrap px-2.5 py-2 text-xs font-medium',
                  line.kind === k.value ? k.on : 'bg-surface text-ink-3',
                )}
              >
                {k.label}
              </button>
            ))}
          </div>
          <Combobox
            id={`${baseId}-reason-${line.uid}`}
            name="reason"
            options={reasonOptionsFor(line.kind, suggestions)}
            maxLength={200}
            required
            dialogAutofocus={dialogAutofocus && i === 0}
            placeholder="เลือกรายการ หรือพิมพ์เอง"
            className="col-span-2 min-w-0 sm:col-span-1"
          />
          {/* text + inputMode (not type=number): Safari lets arbitrary text into
              number inputs; the pattern is the rule the server re-checks. */}
          <Input
            name="amount"
            type="text"
            inputMode="decimal"
            pattern="\d+(\.\d{1,2})?"
            title="ตัวเลข เช่น 1500 หรือ 1500.50"
            placeholder="บาท"
            aria-label={`จำนวนเงิน (บาท) รายการที่ ${i + 1}`}
            required
            className="col-span-2 text-right sm:col-span-1"
          />
          <button
            type="button"
            onClick={() => setLines((all) => all.filter((l) => l.uid !== line.uid))}
            disabled={lines.length === 1}
            aria-label={`เอารายการที่ ${i + 1} ออก`}
            className="grid size-8 place-items-center rounded-md text-ink-4 transition hover:bg-red-50 hover:text-red-700 disabled:invisible"
          >
            ✕
          </button>
        </fieldset>
      ))}
      {lines.length < MAX_LINES && (
        <button
          type="button"
          onClick={add}
          className="rounded-md px-2 py-1.5 text-sm font-medium text-primary-700 hover:bg-primary-50"
        >
          + เพิ่มอีกรายการ
        </button>
      )}
    </div>
  );
}
