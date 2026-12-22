import { expect, type Locator, type Page, test } from '@playwright/test';
import { Prisma } from '@prisma/client';
import { loginAsAdmin } from './helpers/auth';
import { cleanupE2eRecords, e2eId, prisma } from './helpers/db';

/**
 * The payroll row pop-up saves several เงินเพิ่ม/เงินลด lines at once, and starts
 * again on one empty line: leftovers would be ready to be sent twice.
 */
test.describe('Payroll row pop-up — several lines', () => {
  const suffix = e2eId();
  const month = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' }).slice(0, 7);
  let employeeId: string;

  test.beforeAll(async () => {
    const branch = await prisma.branch.create({ data: { name: `e2e-Branch-${suffix}` } });
    const user = await prisma.user.create({ data: {} });
    const emp = await prisma.employee.create({
      data: {
        userId: user.id,
        firstName: 'e2e-Lines',
        lastName: `e2e-${suffix}`,
        branchId: branch.id,
        salaryType: 'Monthly',
        baseSalary: new Prisma.Decimal(20_000),
        status: 'Active',
        hiredAt: new Date('2026-01-01'),
      },
    });
    employeeId = emp.id;
    await prisma.payroll.create({
      data: {
        employeeId,
        month,
        status: 'Draft',
        incomeBase: new Prisma.Decimal(20_000),
        netPay: new Prisma.Decimal(20_000),
      },
    });
  });

  test.afterAll(async () => {
    await prisma.payrollAdjustment.deleteMany({ where: { employeeId } });
    await prisma.payroll.deleteMany({ where: { employeeId } });
    await cleanupE2eRecords();
  });

  async function fillLine(page: Page, line: Locator, reason: string, amount: string) {
    await line.locator('button[aria-haspopup="listbox"]').click();
    await page.keyboard.type(reason);
    await page.keyboard.press('Enter');
    await line.locator('input[name="amount"]').fill(amount);
  }

  test('saves two lines in one go, then resets', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto(`/admin/payroll?m=${month}`);
    const openPopUp = () =>
      page
        .getByRole('row', { name: new RegExp(suffix) })
        .getByRole('button', { name: /เพิ่ม\/ลด/ })
        .click();
    await openPopUp();

    const dialog = page.getByRole('dialog');
    const lines = dialog.locator('fieldset');
    await fillLine(page, lines.nth(0), 'e2e-commission', '500');
    await dialog.getByRole('button', { name: '+ เพิ่มอีกรายการ' }).click();
    await lines.nth(1).getByRole('button', { name: '− ลด' }).click();
    await fillLine(page, lines.nth(1), 'e2e-uniform', '100');
    await dialog.getByRole('button', { name: 'บันทึก + คำนวณใหม่' }).click();

    // Saving redirects with a message, which closes the pop-up.
    await page.waitForURL(/msg=/);
    await expect(dialog).toBeHidden();
    await openPopUp();
    await expect(dialog.getByText('e2e-commission')).toBeVisible();
    await expect(dialog.getByText('e2e-uniform')).toBeVisible();
    await expect(lines).toHaveCount(1);
    await expect(lines.locator('input[name="amount"]')).toHaveValue('');

    const rows = await prisma.payrollAdjustment.findMany({ where: { employeeId } });
    expect(rows.map((r) => [r.kind, Number(r.amount)]).sort()).toEqual([
      ['Deduction', 100],
      ['Income', 500],
    ]);
    const pay = await prisma.payroll.findFirstOrThrow({ where: { employeeId, month } });
    expect(Number(pay.netPay)).toBe(20_400);
  });
});
