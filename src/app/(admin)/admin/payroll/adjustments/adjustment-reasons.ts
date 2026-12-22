import type { ReasonSuggestions } from './_reason-options';

/** Common starter reasons, by kind. Merged with previously-used reasons from
 *  the DB to populate the รายการ combobox — admins pick one or type a new one. */
const PRESET_REASONS: ReasonSuggestions = {
  // Empty until M2 gives the form a Tax option. One preset, not a list:
  // a tax line is the same line every month, and offering variants would
  // invite free-text drift in the one field ภ.ง.ด.1 has to group by.
  Tax: [],
  Income: ['ค่าคอมมิชชั่น', 'โบนัส', 'ค่าตำแหน่ง', 'เบี้ยขยัน', 'ค่าน้ำมัน', 'ค่าเดินทาง', 'เงินช่วยเหลือ'],
  Deduction: [
    'หักค่าชุดฟอร์ม',
    'หักค่าปรับ',
    'หักของเสียหาย',
    'หักค่าอุปกรณ์',
    'หักเงินกู้/ผ่อน',
    'หักขาดงาน',
    'หักมาสาย',
  ],
};

/** Reasons used before (most used first), then the presets, without repeats. */
export function reasonOptionsFor(
  kind: 'Income' | 'Deduction' | 'Tax',
  used: ReasonSuggestions,
): string[] {
  return Array.from(new Set([...used[kind], ...PRESET_REASONS[kind]]));
}
