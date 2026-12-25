'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { type ActionResult, ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog } from '@/components/ui/dialog';
import { moneyDaysFor } from '@/lib/payroll/penalty-settlement';

/**
 * `หักจากสิทธิ{leaveType} {days} วัน` — the same phrase `document.ts` uses on
 * the employee's LIFF payslip (`payslip.deduct.settled*` in messages/th.json)
 * for a penalty settled with leave, so the two surfaces read consistently.
 */
function settledNote(settledDays: number, leaveTypeName: string | null): string {
  if (settledDays <= 0) return '';
  return ` (หักจากสิทธิ${leaveTypeName ?? 'วันลา'} ${settledDays} วัน)`;
}

export type RowDetailVM = import('@/lib/payroll/run').PayrollRowDetail;
export type FrozenSlipVM = {
  incomeBase: string;
  incomeAllowance: string;
  incomeOt: string;
  incomeLeavePayout: string;
  incomeOther: string;
  deductSso: string;
  deductAttendance: string;
  deductLeave: string;
  deductAdvance: string;
  deductDebt: string;
  deductOther: string;
  netPay: string;
};

type Props = {
  employeeName: string;
  status: 'Draft' | 'Published' | 'Locked';
  monthLabel: string;
  month: string;
  employeeId: string;
  /** Server action to fetch detail on demand — Draft rows only. */
  loadDetail: (employeeId: string, month: string) => Promise<RowDetailVM | null>;
  /** Frozen stored buckets — Published/Locked rows only (no recompute). */
  frozen: FrozenSlipVM | null;
  canPublish: boolean;
  publishAction: (employeeId: string, month: string) => Promise<ActionResult>;
  lineLinked: boolean;
  resendAction: (employeeId: string, month: string) => Promise<ActionResult>;
};

function Line({ label, formula, value }: { label: string; formula?: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-sm">
      <div className="min-w-0">
        <span className="text-ink-1">{label}</span>
        {formula && <span className="ml-2 text-[11px] text-ink-4">{formula}</span>}
      </div>
      <span className="shrink-0 font-mono text-ink-2">{value}</span>
    </div>
  );
}

function SlipPreviewPane({ month, employeeId }: { month: string; employeeId: string }) {
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewKey, setPreviewKey] = useState(0); // bump to retry (re-mounts the iframe)
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-ink-3">ตัวอย่างสลิป (PDF)</p>
        {/* Honest retry: a 500/blank still "loads" into the iframe, so we
            can't auto-detect failure — a manual reload re-mounts it. */}
        <button
          type="button"
          onClick={() => {
            setPreviewKey((k) => k + 1);
            setPreviewLoading(true);
          }}
          className="rounded-md px-2 py-1 text-xs font-medium text-primary-700 hover:bg-primary-50"
        >
          โหลดใหม่
        </button>
      </div>
      <div className="relative">
        {previewLoading && (
          <div className="absolute inset-0 z-10 grid place-items-center rounded-lg bg-surface/80">
            <div className="flex flex-col items-center gap-2">
              <span
                className="size-7 animate-spin rounded-full border-4 border-primary-200 border-t-primary-600"
                aria-hidden="true"
              />
              <p className="text-xs text-ink-3">กำลังสร้างตัวอย่างสลิป…</p>
            </div>
          </div>
        )}
        <iframe
          key={previewKey}
          title="ตัวอย่างสลิปเงินเดือน"
          src={`/admin/payroll/preview-html?m=${month}&employeeId=${employeeId}`}
          className="h-[50dvh] w-full rounded-lg border border-line lg:h-[70vh]"
          onLoad={() => setPreviewLoading(false)}
        />
      </div>
    </div>
  );
}

function SentStatusFooter({
  lineLinked,
  canPublish,
  employeeId,
  month,
  resendAction,
}: {
  lineLinked: boolean;
  canPublish: boolean;
  employeeId: string;
  month: string;
  resendAction: (employeeId: string, month: string) => Promise<ActionResult>;
}) {
  const [justSent, setJustSent] = useState(false);

  if (!lineLinked) {
    return (
      <div className="mt-5 border-t border-line-soft pt-4 text-xs text-amber-700">
        ยังไม่ได้เชื่อมบัญชี LINE — พนักงานยังเปิดสลิปใน LINE ไม่ได้
      </div>
    );
  }

  return (
    <div className="mt-5 flex items-center justify-between gap-3 border-t border-line-soft pt-4">
      <div className="min-w-0 text-xs">
        {/* Publishing pushes nothing (since 2026-07-19) — the slip is in the
            employee's LINE menu, and sending it is the admin's choice. */}
        <p className="font-medium text-green-700">✓ พนักงานเปิดสลิปนี้ได้จากเมนู LINE</p>
        <p className="mt-0.5 text-ink-4">
          ระบบไม่ส่งข้อความแจ้งเอง — กด “ส่งทาง LINE” ถ้าต้องการส่งสลิปให้คนนี้
        </p>
        {justSent && (
          <p className="mt-0.5 font-medium text-primary-700">ส่งแล้ว · อาจใช้เวลาสักครู่จึงจะถึงพนักงาน</p>
        )}
      </div>
      {canPublish && (
        <ConfirmDialog
          trigger={(openConfirm) => (
            <Button type="button" variant="secondary" size="sm" onClick={openConfirm}>
              ส่งทาง LINE
            </Button>
          )}
          title="ส่งสลิปทาง LINE?"
          description="พนักงานจะได้รับข้อความพร้อมสลิปงวดนี้ทาง LINE"
          confirmLabel="ส่ง"
          tone="primary"
          refreshOnSuccess={false}
          action={async () => {
            const result = await resendAction(employeeId, month);
            if (result.ok) setJustSent(true);
            return result;
          }}
        />
      )}
    </div>
  );
}

export function RowDetail({
  employeeName,
  status,
  monthLabel,
  month,
  employeeId,
  loadDetail,
  frozen,
  canPublish,
  publishAction,
  lineLinked,
  resendAction,
}: Props) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<RowDetailVM | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!open || status !== 'Draft' || hasLoaded) return;
    let cancelled = false;
    setLoading(true);
    setError(false);
    loadDetail(employeeId, month)
      .then((result) => {
        if (!cancelled) {
          setDetail(result);
          setHasLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(true);
          setHasLoaded(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, status, hasLoaded, loadDetail, employeeId, month]);

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="shrink-0 whitespace-nowrap"
      >
        ดูรายละเอียด
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`สลิปเงินเดือน — ${employeeName}`}
        // Bound the height so a tall preview never overflows the viewport
        // unreachably (the panel has no internal scroll otherwise). md width
        // closes the tablet gap: iPad portrait (<lg) was stuck at max-w-lg,
        // narrower than the A4 preview, so the PDF got clipped.
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg md:max-w-3xl lg:max-w-6xl"
      >
        <p className="mt-1 text-xs text-ink-3">งวด {monthLabel}</p>
        {status === 'Draft' ? (
          loading ? (
            <div className="mt-6 flex flex-col items-center gap-3">
              <span
                className="size-8 animate-spin rounded-full border-4 border-primary-200 border-t-primary-600"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-ink-1">กำลังโหลดรายละเอียด…</p>
            </div>
          ) : error ? (
            <div className="mt-6 flex flex-col items-center gap-3">
              <p className="text-sm text-red-600">โหลดรายละเอียดไม่สำเร็จ</p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setError(false);
                  setHasLoaded(false);
                }}
              >
                ลองใหม่
              </Button>
            </div>
          ) : detail ? (
            <div className="mt-4 lg:flex lg:gap-6">
              <div className="space-y-4 lg:flex-[2] lg:min-w-0">
                {/* รายได้ */}
                <section>
                  <h3 className="text-xs font-semibold text-ink-3">รายได้</h3>
                  <Line
                    label="ฐานเงินเดือน"
                    formula={
                      detail.firstMonth
                        ? `${detail.firstMonth.fullBase} − ${detail.firstMonth.daysOff} วันก่อนเริ่มงาน × ${detail.firstMonth.perDay}`
                        : undefined
                    }
                    value={detail.incomeBase}
                  />
                  {detail.incomeAllowance !== '0.00' && (
                    <Line label="เงินพิเศษ" value={`+${detail.incomeAllowance}`} />
                  )}
                  {detail.incomeOt !== '0.00' && (
                    <Line label="ค่าล่วงเวลา (OT)" value={`+${detail.incomeOt}`} />
                  )}
                  {detail.leavePayouts.map((p) => (
                    <Line
                      key={p.leaveTypeName}
                      label={`จ่ายคืน${p.leaveTypeName}คงเหลือ`}
                      formula={`${p.days} วัน × ${p.perDay}`}
                      value={`+${p.amount}`}
                    />
                  ))}
                  {detail.adjustments
                    .filter((a) => a.kind === 'Income')
                    .map((a, idx) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: adjustments have no stable id; list is immutable within this render
                      <Line key={`inc-${idx}`} label={a.reason} value={`+${a.amount}`} />
                    ))}
                </section>
                {/* รายการหัก — with formulas */}
                <section className="border-t border-line-soft pt-3">
                  <h3 className="text-xs font-semibold text-ink-3">รายการหัก</h3>
                  {detail.breakdown.sso.applied !== '0.00' && (
                    <Line
                      label="ประกันสังคม"
                      formula={`${detail.breakdown.sso.cappedBase} × ${detail.breakdown.sso.rate}${detail.breakdown.sso.capped ? ` (สูงสุด ${detail.breakdown.sso.amountCap})` : ''}`}
                      value={`-${detail.breakdown.sso.applied}`}
                    />
                  )}
                  {(detail.breakdown.attendance.absent.money !== '0.00' ||
                    detail.breakdown.attendance.absent.settledDays > 0) && (
                    <Line
                      label="ขาดงาน"
                      formula={`${moneyDaysFor(detail.breakdown.attendance.absent.count, detail.breakdown.attendance.absent.settledDays)} วัน × ${detail.breakdown.attendance.absent.perDay}${settledNote(detail.breakdown.attendance.absent.settledDays, detail.breakdown.attendance.absent.leaveTypeName)}`}
                      value={`-${detail.breakdown.attendance.absent.money}`}
                    />
                  )}
                  {(detail.breakdown.attendance.lateTier1.money !== '0.00' ||
                    detail.breakdown.attendance.lateTier1.settledDays > 0) && (
                    <Line
                      label="มาสาย"
                      formula={
                        detail.breakdown.attendance.lateTier1.mode === 'threeStrike'
                          ? `${detail.breakdown.attendance.lateTier1.count} ครั้ง → ${moneyDaysFor(detail.breakdown.attendance.lateTier1.days ?? 0, detail.breakdown.attendance.lateTier1.settledDays)} วัน × ${detail.breakdown.attendance.lateTier1.perUnit}${settledNote(detail.breakdown.attendance.lateTier1.settledDays, detail.breakdown.attendance.lateTier1.leaveTypeName)}`
                          : `${detail.breakdown.attendance.lateTier1.count} ครั้ง × ${detail.breakdown.attendance.lateTier1.perUnit}`
                      }
                      value={`-${detail.breakdown.attendance.lateTier1.money}`}
                    />
                  )}
                  {(detail.breakdown.attendance.lateSevere.money !== '0.00' ||
                    detail.breakdown.attendance.lateSevere.settledDays > 0) && (
                    <Line
                      label={`มาสายเกิน ${detail.breakdown.attendance.lateSevere.thresholdMin} นาที`}
                      formula={`${moneyDaysFor(detail.breakdown.attendance.lateSevere.days, detail.breakdown.attendance.lateSevere.settledDays)} วัน × ${detail.breakdown.attendance.lateSevere.perDay}${settledNote(detail.breakdown.attendance.lateSevere.settledDays, detail.breakdown.attendance.lateSevere.leaveTypeName)}`}
                      value={`-${detail.breakdown.attendance.lateSevere.money}`}
                    />
                  )}
                  {detail.breakdown.attendance.earlyLeave.money !== '0.00' && (
                    <Line
                      label="ออกก่อนเวลา"
                      formula={`${detail.breakdown.attendance.earlyLeave.count} ครั้ง × ${detail.breakdown.attendance.earlyLeave.perUnit}`}
                      value={`-${detail.breakdown.attendance.earlyLeave.money}`}
                    />
                  )}
                  {detail.advances.map((a, idx) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: advances have no stable id; list is immutable within a render
                    <Line key={`adv-${idx}`} label="หักเบิกล่วงหน้า" value={`-${a.amount}`} />
                  ))}
                  {detail.debts.map((d, idx) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: debts have no stable id; list is immutable within a render
                    <Line key={`debt-${idx}`} label="หักหนี้/ผ่อน" value={`-${d.amount}`} />
                  ))}
                  {detail.leaveDeductions.map((l, idx) => (
                    <Line
                      // biome-ignore lint/suspicious/noArrayIndexKey: leave lines have no stable id; list is immutable within this render
                      key={`lv-${idx}`}
                      label="ลาเกินสิทธิ"
                      formula={`เกิน ${l.overMinutes} นาที`}
                      value={`-${l.deduct}`}
                    />
                  ))}
                  {detail.adjustments
                    .filter((a) => a.kind === 'Deduction')
                    .map((a, idx) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: adjustments have no stable id; list is immutable within this render
                      <Line key={`ded-${idx}`} label={a.reason} value={`-${a.amount}`} />
                    ))}
                </section>
                {/* สุทธิ */}
                <section className="flex items-baseline justify-between border-t border-line pt-3">
                  <span className="text-sm font-semibold text-ink-1">เงินสุทธิ</span>
                  <span className="font-mono text-lg font-bold text-primary-700">
                    {detail.netPay}
                  </span>
                </section>
              </div>

              {/* RIGHT: slip preview (HTML, near-instant) — auto-shown on open,
                  beside the breakdown on wide screens, stacked below on narrow. */}
              <div className="mt-4 border-t border-line-soft pt-4 lg:mt-0 lg:flex-[3] lg:min-w-0 lg:border-t-0 lg:border-l lg:border-line-soft lg:pl-6 lg:pt-0">
                <SlipPreviewPane month={month} employeeId={employeeId} />
              </div>
            </div>
          ) : (
            <p className="mt-4 text-sm text-ink-3">ไม่มีข้อมูลการคำนวณสำหรับงวดนี้</p>
          )
        ) : frozen ? (
          /* Published/Locked — frozen stored buckets (left) + the real slip
             preview (right), mirroring the Draft layout. */
          <>
            <div className="mt-4 lg:flex lg:gap-6">
              <div className="space-y-4 lg:flex-[2] lg:min-w-0">
                <section>
                  <h3 className="text-xs font-semibold text-ink-3">รายได้</h3>
                  <Line label="ฐานเงินเดือน" value={frozen.incomeBase} />
                  {frozen.incomeAllowance !== '0.00' && (
                    <Line label="เงินพิเศษ" value={`+${frozen.incomeAllowance}`} />
                  )}
                  {frozen.incomeOt !== '0.00' && (
                    <Line label="ค่าล่วงเวลา (OT)" value={`+${frozen.incomeOt}`} />
                  )}
                  {frozen.incomeLeavePayout !== '0.00' && (
                    <Line label="จ่ายคืนวันลาคงเหลือ" value={`+${frozen.incomeLeavePayout}`} />
                  )}
                  {frozen.incomeOther !== '0.00' && (
                    <Line label="เงินเพิ่ม" value={`+${frozen.incomeOther}`} />
                  )}
                </section>
                <section className="border-t border-line-soft pt-3">
                  <h3 className="text-xs font-semibold text-ink-3">รายการหัก</h3>
                  {frozen.deductSso !== '0.00' && (
                    <Line label="ประกันสังคม" value={`-${frozen.deductSso}`} />
                  )}
                  {frozen.deductAttendance !== '0.00' && (
                    <Line label="หักขาด/ลา/สาย" value={`-${frozen.deductAttendance}`} />
                  )}
                  {frozen.deductLeave !== '0.00' && (
                    <Line label="ลาเกินสิทธิ" value={`-${frozen.deductLeave}`} />
                  )}
                  {frozen.deductAdvance !== '0.00' && (
                    <Line label="หักเบิกล่วงหน้า" value={`-${frozen.deductAdvance}`} />
                  )}
                  {frozen.deductDebt !== '0.00' && (
                    <Line label="หักหนี้/ผ่อน" value={`-${frozen.deductDebt}`} />
                  )}
                  {frozen.deductOther !== '0.00' && (
                    <Line label="หักอื่น ๆ" value={`-${frozen.deductOther}`} />
                  )}
                </section>
                <section className="flex items-baseline justify-between border-t border-line pt-3">
                  <span className="text-sm font-semibold text-ink-1">เงินสุทธิ</span>
                  <span className="font-mono text-lg font-bold text-primary-700">
                    {frozen.netPay}
                  </span>
                </section>
              </div>
              <div className="mt-4 border-t border-line-soft pt-4 lg:mt-0 lg:flex-[3] lg:min-w-0 lg:border-t-0 lg:border-l lg:border-line-soft lg:pl-6 lg:pt-0">
                <SlipPreviewPane month={month} employeeId={employeeId} />
              </div>
            </div>
            <SentStatusFooter
              lineLinked={lineLinked}
              canPublish={canPublish}
              employeeId={employeeId}
              month={month}
              resendAction={resendAction}
            />
          </>
        ) : (
          <p className="mt-4 text-sm text-ink-3">ไม่มีข้อมูลการคำนวณสำหรับงวดนี้</p>
        )}

        {canPublish && status === 'Draft' && detail && (
          <div className="mt-5 flex justify-end border-t border-line-soft pt-4">
            <ConfirmDialog
              trigger={(openConfirm) => (
                <Button type="button" onClick={openConfirm}>
                  เผยแพร่สลิป
                </Button>
              )}
              title="เผยแพร่สลิปนี้?"
              description={`เผยแพร่สลิปของ ${employeeName} งวด ${monthLabel} — พนักงานเปิดดูได้จากเมนูสลิปใน LINE ระบบไม่ส่งข้อความแจ้ง — ดำเนินการแล้วย้อนกลับไม่ได้`}
              confirmLabel="เผยแพร่"
              tone="primary"
              action={() => publishAction(employeeId, month)}
            />
          </div>
        )}
      </Dialog>
    </>
  );
}
