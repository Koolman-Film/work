'use client';

import { useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Button } from '@/components/ui/button';
import { type ActionResult, ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog } from '@/components/ui/dialog';
import { DialogFooter } from '@/components/ui/dialog-footer';
import { FormField } from '@/components/ui/form-field';
import { MonthPicker } from '@/components/ui/month-picker';
import type { ReasonSuggestions } from './adjustments/_reason-options';
import { AdjustmentLines } from './adjustments/adjustment-lines';

/**
 * Per-row "เพิ่ม/ลด" action on the payroll run table.
 *
 * Opens a modal with the employee + month already locked in (the row IS the
 * context — no re-selecting from a dropdown), lists the adjustments already
 * applying to this month with one-click delete, and a quick-add form.
 * The server actions auto-recalculate the month's Drafts on save, so the
 * table numbers update in the same round-trip.
 */

export type RowAdjustment = {
  id: string;
  kind: 'Income' | 'Deduction' | 'Tax';
  reason: string;
  /** Pre-formatted "฿1,500.00" — Decimal never crosses to the client. */
  amountLabel: string;
  /** "2026-06" / "2026-05 เป็นต้นไป" / "2026-05 – 2026-07" */
  windowLabel: string;
};

type Props = {
  employeeId: string;
  employeeName: string;
  month: string;
  monthLabel: string;
  adjustments: RowAdjustment[];
  reasonSuggestions: ReasonSuggestions;
  createAction: (formData: FormData) => Promise<void>;
  deleteAction: (id: string, month: string) => Promise<ActionResult>;
};

function PendingOverlay({ label }: { label: string }) {
  const { pending } = useFormStatus();
  if (!pending) return null;
  return (
    <div className="absolute inset-0 z-10 grid place-items-center rounded-2xl bg-surface/80">
      <div className="flex flex-col items-center gap-3">
        <span
          className="size-8 animate-spin rounded-full border-4 border-primary-200 border-t-primary-600"
          aria-hidden="true"
        />
        <p className="text-sm font-medium text-ink-1">{label}</p>
      </div>
    </div>
  );
}

function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending}>
      {label}
    </Button>
  );
}

export function RowAdjust({
  employeeId,
  employeeName,
  month,
  monthLabel,
  adjustments,
  reasonSuggestions,
  createAction,
  deleteAction,
}: Props) {
  const [open, setOpen] = useState(false);
  const [formRun, setFormRun] = useState(0);
  const [frequency, setFrequency] = useState<'once' | 'monthly' | 'range'>('once');

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => setOpen(true)}
        className="shrink-0 whitespace-nowrap"
      >
        + เพิ่ม/ลด
        {adjustments.length > 0 && (
          <span className="ml-1.5 rounded-full bg-brand-solid px-1.5 py-0.5 font-display text-[10px] font-bold leading-none text-white">
            {adjustments.length}
          </span>
        )}
      </Button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`เงินเพิ่ม/เงินลด — ${employeeName}`}
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
      >
        <p className="mt-1 text-xs text-ink-3">งวด {monthLabel}</p>

        {/* Existing adjustments applying to this month */}
        {adjustments.length > 0 && (
          <ul className="mt-4 divide-y divide-line-soft rounded-xl border border-line">
            {adjustments.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate text-ink-1">
                    <span
                      className={
                        a.kind === 'Income'
                          ? 'font-medium text-emerald-700'
                          : 'font-medium text-red-700'
                      }
                    >
                      {a.kind === 'Income' ? '+' : '−'}
                      {a.amountLabel}
                    </span>{' '}
                    {a.reason}
                  </p>
                  <p className="text-[11px] text-ink-4">{a.windowLabel}</p>
                </div>
                <ConfirmDialog
                  trigger={(openConfirm) => (
                    <button
                      type="button"
                      onClick={openConfirm}
                      className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
                    >
                      ลบ
                    </button>
                  )}
                  title="ลบรายการนี้?"
                  description={`${a.kind === 'Income' ? 'เงินเพิ่ม' : 'เงินลด'} "${a.reason}" ${a.amountLabel} (${a.windowLabel}) — งวดที่เผยแพร่แล้วไม่เปลี่ยน แต่งวดฉบับร่างจะถูกคำนวณใหม่ทันที`}
                  confirmLabel="ลบรายการ"
                  tone="danger"
                  action={() => deleteAction(a.id, month)}
                />
              </li>
            ))}
          </ul>
        )}

        {/* Quick-add */}
        <form
          action={createAction}
          // React resets the form once the save finishes: start again on one
          // empty line, or the saved lines would sit there ready to be sent twice.
          onReset={() => {
            setFormRun((n) => n + 1);
            setFrequency('once');
          }}
          className="relative mt-4 space-y-4"
        >
          <input type="hidden" name="employeeId" value={employeeId} />
          {/* `month` drives readMonth() in createRowAdjustment (recompute + redirect
              target); `startMonth` is the adjustment's own start (schema). Both are
              the row's month here, but the action reads them separately. */}
          <input type="hidden" name="month" value={month} />
          <input type="hidden" name="startMonth" value={month} />
          <input type="hidden" name="frequency" value={frequency} />

          <AdjustmentLines key={formRun} suggestions={reasonSuggestions} dialogAutofocus />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              label="ความถี่"
              htmlFor={`freq-${employeeId}`}
              className={frequency === 'range' ? '' : 'sm:col-span-2'}
            >
              <select
                id={`freq-${employeeId}`}
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as typeof frequency)}
                className="block w-full rounded-lg border border-line-strong px-3 py-2 text-sm focus:border-primary-500 focus:ring-primary-500"
              >
                <option value="once">รายครั้ง (เฉพาะงวดนี้)</option>
                <option value="monthly">รายเดือน (ตั้งแต่งวดนี้ไป)</option>
                <option value="range">ตามช่วงเวลา</option>
              </select>
            </FormField>
            {frequency === 'range' && (
              <FormField label="ถึงเดือน" htmlFor={`end-${employeeId}`} required>
                <MonthPicker
                  id={`end-${employeeId}`}
                  name="endMonth"
                  defaultValue={month}
                  min={month}
                  className="w-full"
                />
              </FormField>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(false)}>
              ปิด
            </Button>
            <SubmitButton label="บันทึก + คำนวณใหม่" />
          </DialogFooter>

          <PendingOverlay label="กำลังบันทึกและคำนวณใหม่…" />
        </form>
      </Dialog>
    </>
  );
}
