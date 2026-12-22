'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { auditLog } from '@/lib/audit/log';
import { requireGlobalPermission } from '@/lib/auth/require-global-permission';
import { prisma } from '@/lib/db/prisma';
import { payrollMoneySchema, toPayrollConfigData } from '@/lib/payroll/money-config';

export async function updatePayrollConfig(formData: FormData) {
  const { user } = await requireGlobalPermission('settings.payroll.manage');

  const parsed = payrollMoneySchema.safeParse({
    ssoRatePercent: formData.get('ssoRatePercent'),
    ssoSalaryCap: formData.get('ssoSalaryCap'),
    ssoAmountCap: formData.get('ssoAmountCap'),
    otMultiplier: formData.get('otMultiplier'),
    otHolidayWorkMultiplier: formData.get('otHolidayWorkMultiplier'),
    otHolidayOtMultiplier: formData.get('otHolidayOtMultiplier'),
    workingDaysPerMonth: formData.get('workingDaysPerMonth'),
    otThresholdMinutes: formData.get('otThresholdMinutes'),
    absentDeductionPerDay: formData.get('absentDeductionPerDay'),
    lateDeduction: formData.get('lateDeduction'),
    earlyLeaveDeduction: formData.get('earlyLeaveDeduction'),
    advanceMinRemaining: formData.get('advanceMinRemaining'),
    advanceBlackoutDays: formData.get('advanceBlackoutDays'),
    leaveDeductMaxPercent: formData.get('leaveDeductMaxPercent'),
    absenceDerivedFrom: formData.get('absenceDerivedFrom'),
    firstMonthProrationFrom: formData.get('firstMonthProrationFrom'),
    advanceFromDay: formData.get('advanceFromDay'),
    advanceToDay: formData.get('advanceToDay'),
  });
  if (!parsed.success) {
    redirect(
      `/admin/settings/payroll?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? 'ข้อมูลไม่ถูกต้อง')}`,
    );
  }

  // PayrollConfig is a seeded singleton — UPDATE only, never create.
  const before = await prisma.payrollConfig.findFirst();
  if (!before) {
    redirect(
      `/admin/settings/payroll?error=${encodeURIComponent('ยังไม่มีการตั้งค่าระบบ (PayrollConfig) — รัน seed ก่อน')}`,
    );
  }

  const data = toPayrollConfigData(parsed.data);
  await prisma.payrollConfig.update({
    where: { id: before.id },
    data,
  });

  auditLog({
    actorId: user.id,
    action: 'payrollConfig.update',
    entityType: 'PayrollConfig',
    entityId: before.id,
    before: {
      ssoRate: before.ssoRate.toString(),
      ssoSalaryCap: before.ssoSalaryCap.toString(),
      ssoAmountCap: before.ssoAmountCap.toString(),
      otMultiplier: before.otMultiplier.toString(),
      otHolidayWorkMultiplier: before.otHolidayWorkMultiplier.toString(),
      otHolidayOtMultiplier: before.otHolidayOtMultiplier.toString(),
      workingDaysPerMonth: before.workingDaysPerMonth,
      otThresholdMinutes: before.otThresholdMinutes,
      absentDeductionPerDay: before.absentDeductionPerDay.toString(),
      lateDeduction: before.lateDeduction.toString(),
      earlyLeaveDeduction: before.earlyLeaveDeduction.toString(),
      advanceMinRemaining: before.advanceMinRemaining.toString(),
      advanceBlackoutDays: before.advanceBlackoutDays,
      leaveDeductMaxPercent: before.leaveDeductMaxPercent,
      // Audit-logged deliberately: this switch decides whether payroll charges
      // for days nobody keyed. Turning it on, or moving it earlier, changes
      // people's pay, so the trail has to show who did it and when.
      absenceDerivedFrom: before.absenceDerivedFrom?.toISOString().slice(0, 10) ?? null,
      firstMonthProrationFrom: before.firstMonthProrationFrom?.toISOString().slice(0, 10) ?? null,
      advanceFromDay: before.advanceFromDay,
      advanceToDay: before.advanceToDay,
    },
    after: {
      ssoRate: String(data.ssoRate),
      ssoSalaryCap: String(data.ssoSalaryCap),
      ssoAmountCap: String(data.ssoAmountCap),
      otMultiplier: String(data.otMultiplier),
      otHolidayWorkMultiplier: String(data.otHolidayWorkMultiplier),
      otHolidayOtMultiplier: String(data.otHolidayOtMultiplier),
      workingDaysPerMonth: data.workingDaysPerMonth,
      otThresholdMinutes: data.otThresholdMinutes,
      absentDeductionPerDay: String(data.absentDeductionPerDay),
      lateDeduction: String(data.lateDeduction),
      earlyLeaveDeduction: String(data.earlyLeaveDeduction),
      advanceMinRemaining: String(data.advanceMinRemaining),
      advanceBlackoutDays: data.advanceBlackoutDays,
      leaveDeductMaxPercent: data.leaveDeductMaxPercent,
      absenceDerivedFrom: parsed.data.absenceDerivedFrom || null,
      firstMonthProrationFrom: parsed.data.firstMonthProrationFrom || null,
      advanceFromDay: parsed.data.advanceFromDay,
      advanceToDay: parsed.data.advanceToDay,
    },
    metadata: { source: 'admin-ui', section: 'payroll-money' },
  });

  revalidatePath('/admin/settings/payroll');
  redirect('/admin/settings/payroll?ok=1');
}
