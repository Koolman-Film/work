import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { canActOnEmployeeBranches, getPermittedBranches } from '@/lib/auth/branch-scope';
import { requirePermission } from '@/lib/auth/check-permission';
import { prisma } from '@/lib/db/prisma';
import { isLocale } from '@/lib/i18n/config';
import { loadEmployeePayslipHistory } from '@/lib/payslip/history';
import { resolveStoredImageUrl } from '@/lib/storage/signed-urls';
import { loadEmployeeFormOptions } from '../../_load-options';
import { archiveEmployee, deleteEmployee, updateEmployee } from '../../actions';
import { EMPLOYEE_FORM_ID, EmployeeForm } from '../../employee-form';
import { PairingCard } from '../../pairing-card';
import { DangerActions } from './danger-actions';
import { EntitlementsSection } from './entitlements-section';
import { LocaleDefaultCard } from './locale-default-card';
import { PayslipHistorySection } from './payslip-history-section';
import { ProfileHeader } from './profile-header';

type Params = Promise<{ id: string }>;
type SearchParams = Promise<{ error?: string; ok?: string; year?: string }>;

export default async function EditEmployeePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const { user } = await requirePermission('employee.read');
  const { id } = await params;
  const { error, ok, year: yearParam } = await searchParams;
  const currentYear = Number(
    new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }).slice(0, 4),
  );
  const year = yearParam && /^\d{4}$/.test(yearParam) ? Number(yearParam) : currentYear;

  const [emp, options] = await Promise.all([
    prisma.employee.findUnique({
      where: { id },
      select: {
        id: true,
        titlePrefix: true,
        firstName: true,
        lastName: true,
        nickname: true,
        branchId: true,
        assignedBranchIds: true,
        departmentId: true,
        accountingGroupId: true,
        workScheduleId: true,
        salaryType: true,
        baseSalary: true,
        allowanceLabel: true,
        allowanceAmount: true,
        defaultOtRateType: true,
        defaultOtRatePerHour: true,
        defaultOtMultiplier: true,
        status: true,
        canCheckIn: true,
        hasSso: true,
        hiredAt: true,
        photoKey: true,
        dateOfBirth: true,
        bankId: true,
        bankAccountNumber: true,
        bankAccountName: true,
        nationalId: true,
        archivedAt: true,
        inviteToken: true,
        inviteExpiresAt: true,
        branch: { select: { name: true } },
        department: { select: { name: true } },
        workSchedule: { select: { name: true } },
        user: { select: { lineUserId: true, authUserId: true, locale: true } },
      },
    }),
    loadEmployeeFormOptions(),
  ]);
  if (!emp) notFound();

  // Branch-scope enforcement: deny access if actor cannot act on this employee's branches.
  if (
    !canActOnEmployeeBranches(await getPermittedBranches(user, 'employee.read'), [
      emp.branchId,
      ...emp.assignedBranchIds,
    ])
  ) {
    notFound();
  }

  // Scoped admins (non-global) cannot reassign branches — show read-only branch UI.
  const branchReadOnly = (await getPermittedBranches(user, 'employee.update')) !== 'all';

  // Payslip history section is gated separately — payroll.read is a distinct
  // permission from employee.read. Payroll is global-only (see the payroll-gates
  // guardrail): require a GLOBAL grant, never a branch-scoped one, or a scoped
  // grant could leak this employee's net pay.
  const mayPayroll = (await getPermittedBranches(user, 'payroll.read')) === 'all';
  const payslipHistory = mayPayroll ? await loadEmployeePayslipHistory(id) : null;

  const photoUrl = await resolveStoredImageUrl(emp.photoKey);

  // Build absolute base URL from request headers — works dev / preview / prod
  const headerList = await headers();
  const host = headerList.get('host') ?? 'localhost:3000';
  const proto =
    headerList.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  const baseUrl = `${proto}://${host}`;

  return (
    <div className="space-y-6 p-4">
      <ProfileHeader
        // Remount after a save so the photo field starts from what was stored.
        key={emp.photoKey ?? 'no-photo'}
        employee={{
          id: emp.id,
          name: `${emp.firstName} ${emp.lastName}`.trim(),
          nickname: emp.nickname,
          status: emp.status,
          photoKey: emp.photoKey,
          hiredYmd: emp.hiredAt.toISOString().slice(0, 10),
          branch: emp.branch.name,
          department: emp.department?.name ?? null,
          schedule: emp.workSchedule?.name ?? null,
        }}
        photoUrl={photoUrl}
        formId={EMPLOYEE_FORM_ID}
        todayYmd={new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' })}
        lineStatus={
          <LineStatus lineUserId={emp.user.lineUserId} authUserId={emp.user.authUserId} />
        }
      />

      {ok === '1' && (
        <div
          role="status"
          className="rounded-lg bg-success-soft px-4 py-3 text-sm text-success-deep"
        >
          บันทึกเรียบร้อย
        </div>
      )}

      <EmployeeForm
        mode="edit"
        action={updateEmployee.bind(null, id)}
        options={options}
        error={error ? decodeURIComponent(error) : null}
        employeeId={id}
        branchReadOnly={branchReadOnly}
        defaultWorkScheduleId={null}
        initial={{
          titlePrefix: emp.titlePrefix,
          firstName: emp.firstName,
          lastName: emp.lastName,
          nickname: emp.nickname,
          branchId: emp.branchId,
          assignedBranchIds: emp.assignedBranchIds,
          departmentId: emp.departmentId,
          accountingGroupId: emp.accountingGroupId,
          workScheduleId: emp.workScheduleId,
          salaryType: emp.salaryType,
          baseSalary: String(emp.baseSalary),
          allowanceLabel: emp.allowanceLabel,
          allowanceAmount: String(emp.allowanceAmount),
          defaultOtRateType: emp.defaultOtRateType === 'Legal' ? null : emp.defaultOtRateType,
          defaultOtRatePerHour: emp.defaultOtRatePerHour ? String(emp.defaultOtRatePerHour) : null,
          defaultOtMultiplier: emp.defaultOtMultiplier ? String(emp.defaultOtMultiplier) : null,
          status: emp.status,
          canCheckIn: emp.canCheckIn,
          hasSso: emp.hasSso,
          hiredAt: emp.hiredAt.toISOString().slice(0, 10),
          dateOfBirth: emp.dateOfBirth ? emp.dateOfBirth.toISOString().slice(0, 10) : null,
          bankId: emp.bankId,
          bankAccountNumber: emp.bankAccountNumber,
          bankAccountName: emp.bankAccountName,
          nationalId: emp.nationalId,
        }}
        extraActions={
          // Archive + Delete are ConfirmDialog triggers (type="button") in the
          // action bar — they call their bound server actions directly, so
          // there is no nested form.
          emp.archivedAt ? null : (
            <DangerActions
              archiveAction={archiveEmployee.bind(null, id)}
              deleteAction={deleteEmployee.bind(null, id)}
              employeeName={`${emp.firstName} ${emp.lastName}`.trim()}
            />
          )
        }
        belowForm={
          <div className="mt-6 space-y-6">
            <EntitlementsSection employeeId={id} year={year} />
            {mayPayroll && payslipHistory && (
              <PayslipHistorySection employeeId={id} history={payslipHistory} />
            )}
            <LocaleDefaultCard
              employeeId={emp.id}
              currentLocale={isLocale(emp.user.locale) ? emp.user.locale : null}
            />
            <PairingCard
              employeeId={id}
              employeeName={`${emp.firstName} ${emp.lastName}`.trim()}
              inviteToken={emp.inviteToken}
              inviteExpiresAt={emp.inviteExpiresAt}
              lineUserId={emp.user.lineUserId}
              baseUrl={baseUrl}
            />
          </div>
        }
      />
    </div>
  );
}

function LineStatus({
  lineUserId,
  authUserId,
}: {
  lineUserId: string | null;
  authUserId: string | null;
}) {
  if (lineUserId) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-3 py-1 text-xs font-medium text-success-deep">
        <span aria-hidden="true">✅</span>
        LINE เชื่อมแล้ว
      </span>
    );
  }
  if (authUserId) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-400/20 px-3 py-1 text-xs font-medium text-accent-600">
        <span aria-hidden="true">⏳</span>
        รอเชื่อม LINE
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-sunken px-3 py-1 text-xs font-medium text-ink-3">
      <span aria-hidden="true">📩</span>
      ยังไม่ได้ส่งลิงก์
    </span>
  );
}
