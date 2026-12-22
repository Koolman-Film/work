'use client';

import { useId, useState } from 'react';
import { Input } from '@/components/ui/input';

type Mode = 'Legal' | 'PerHourAmount' | 'Multiplier';

/** PayrollConfig's OT rates, for labels: "1.5", "1", "3". */
export type OtRateLabels = { workdayOt: string; holidayWork: string; holidayOt: string };

const SELECT_CLASS =
  'min-h-[38px] rounded-md border border-line-strong bg-surface px-2 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500/30';

type Props = {
  /** Associates the inputs with a form elsewhere in the row (`form=`). Omit
   *  when they already sit inside the form. */
  formId?: string;
  rates: OtRateLabels;
  defaultIsHoliday?: boolean;
  defaultMinutes?: number;
  defaultHolidayWorkMinutes?: number;
  defaultRateType?: Mode | null;
  defaultRatePerHour?: string | null;
  defaultMultiplier?: string | null;
};

function MinutesInput({
  name,
  label,
  formId,
  defaultValue,
  max,
}: {
  name: string;
  label: string;
  formId?: string;
  defaultValue?: number;
  max: number;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-0.5 text-xs text-ink-3">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        form={formId}
        name={name}
        type="number"
        min="0"
        max={max}
        placeholder="นาที"
        defaultValue={defaultValue}
        className="w-28 px-2 py-1.5"
      />
    </div>
  );
}

/** Day type, minutes and rate for one OT entry — shared by the candidate rows
 *  and the manual form. A holiday splits into hours inside normal time and OT. */
export function OtEntryFields({
  formId,
  rates,
  defaultIsHoliday = false,
  defaultMinutes,
  defaultHolidayWorkMinutes,
  defaultRateType,
  defaultRatePerHour,
  defaultMultiplier,
}: Props) {
  const [isHoliday, setIsHoliday] = useState(defaultIsHoliday);
  const [mode, setMode] = useState<Mode>(defaultRateType ?? 'Legal');
  const legal = mode === 'Legal';

  return (
    <div className="flex flex-wrap items-end gap-2">
      <select
        form={formId}
        name="dayType"
        aria-label="ประเภทวัน"
        value={isHoliday ? 'holiday' : 'workday'}
        onChange={(e) => setIsHoliday(e.target.value === 'holiday')}
        className={SELECT_CLASS}
      >
        <option value="workday">วันทำงาน</option>
        <option value="holiday">วันหยุด</option>
      </select>
      {isHoliday && (
        <MinutesInput
          name="holidayWorkMinutes"
          label={`ในเวลางาน${legal ? ` ×${rates.holidayWork}` : ''}`}
          formId={formId}
          defaultValue={defaultHolidayWorkMinutes}
          max={480}
        />
      )}
      <MinutesInput
        name="minutes"
        label={`${isHoliday ? 'นอกเวลางาน' : 'นาที OT'}${
          legal ? ` ×${isHoliday ? rates.holidayOt : rates.workdayOt}` : ''
        }`}
        formId={formId}
        defaultValue={defaultMinutes}
        max={1440}
      />
      <select
        form={formId}
        name="rateType"
        aria-label="วิธีคิดเรท"
        value={mode}
        onChange={(e) => setMode(e.target.value as Mode)}
        className={SELECT_CLASS}
      >
        <option value="Legal">ตามกฎหมาย</option>
        <option value="PerHourAmount">฿/ชม.</option>
        <option value="Multiplier">×เท่า</option>
      </select>
      {mode === 'PerHourAmount' && (
        <Input
          form={formId}
          name="ratePerHour"
          type="number"
          step="1"
          min="0"
          required
          defaultValue={defaultRatePerHour ?? ''}
          placeholder="฿/ชม."
          aria-label="บาทต่อชั่วโมง"
          className="w-24"
        />
      )}
      {mode === 'Multiplier' && (
        <Input
          form={formId}
          name="multiplier"
          type="number"
          step="0.25"
          min="0"
          max="9.99"
          required
          defaultValue={defaultMultiplier ?? ''}
          placeholder="× เช่น 1.5"
          aria-label="ตัวคูณ"
          className="w-24"
        />
      )}
    </div>
  );
}
