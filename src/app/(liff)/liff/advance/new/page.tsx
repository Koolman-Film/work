import { advanceBalanceFor } from '@/lib/advance/available';
import { isInAdvanceBlackout } from '@/lib/advance/blackout';
import { advanceRequestWindow, isInsideRequestWindow } from '@/lib/advance/request-window';
import { requireEmployee } from '@/lib/auth/require-role';
import { prisma } from '@/lib/db/prisma';
import { loadCutoffForEmployee } from '@/lib/payroll/cutoff-load';
import { AdvanceNewForm } from './advance-new-form';

export default async function NewAdvancePage() {
  const { employee } = await requireEmployee();

  // Soft cap for the warning banner — same number the admin approval guard
  // enforces (advanceBalanceFor is the single source of truth). May be null
  // for rate-based employees when earnings can't be computed; the form then
  // simply shows no warning. Submission is never blocked here.
  const balance = await advanceBalanceFor(employee.id);

  // Resolved here and passed down so the form can EXPLAIN the blackout instead
  // of letting someone type an amount and be refused. The real guard is in
  // submitCashAdvance — a disabled button is presentation, and a page held open
  // across midnight would walk straight past it.
  const [cfg, cutoff] = await Promise.all([
    prisma.payrollConfig.findFirst({
      select: { advanceBlackoutDays: true, advanceFromDay: true, advanceToDay: true },
    }),
    loadCutoffForEmployee(employee.id),
  ]);
  const todayYmd = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  const blackout = cfg ? isInAdvanceBlackout(todayYmd, cutoff, cfg.advanceBlackoutDays) : false;

  const requestWindow = advanceRequestWindow(cfg);
  const closedDays = isInsideRequestWindow(todayYmd, requestWindow) ? null : requestWindow;

  return (
    <AdvanceNewForm available={balance.available} blackout={blackout} closedDays={closedDays} />
  );
}
