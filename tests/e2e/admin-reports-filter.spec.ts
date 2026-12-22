import { expect, test } from '@playwright/test';
import { Prisma } from '@prisma/client';
import { loginAsAdmin } from './helpers/auth';
import { cleanupE2eRecords, e2eId, prisma } from './helpers/db';

/**
 * The attendance report: who is listed, and what narrows the list. Three e2e
 * employees in two e2e branches — Alice and Bob late on different days, Cara
 * with nothing to report. June 2026 keeps the rows away from other specs' data.
 */
test.describe('Attendance report', () => {
  const suffix = e2eId();
  const name = (tag: string) => `e2e-${tag} e2e-${suffix}`;
  const PERIOD = 'from=2026-06-01&to=2026-06-30';
  const ids: Record<string, string> = {};

  test.beforeAll(async () => {
    const branchA = await prisma.branch.create({ data: { name: `e2e-BranchA-${suffix}` } });
    const branchB = await prisma.branch.create({ data: { name: `e2e-BranchB-${suffix}` } });
    ids.branchA = branchA.id;
    async function emp(tag: string, branchId: string) {
      const user = await prisma.user.create({ data: {} });
      const e = await prisma.employee.create({
        data: {
          userId: user.id,
          firstName: `e2e-${tag}`,
          lastName: `e2e-${suffix}`,
          branchId,
          salaryType: 'Monthly',
          baseSalary: new Prisma.Decimal(20_000),
          status: 'Active',
          canCheckIn: true,
          hiredAt: new Date('2026-01-01'),
        },
      });
      ids[tag] = e.id;
      return { employeeId: e.id, userId: user.id };
    }
    const late = (e: { employeeId: string; userId: string }, date: string, minutes: number) =>
      prisma.attendance.create({
        data: {
          employeeId: e.employeeId,
          date: new Date(`${date}T00:00:00Z`),
          type: 'Late',
          source: 'Manual',
          durationMinutes: minutes,
          createdById: e.userId,
        },
      });
    const alice = await emp('Alice', branchA.id);
    await late(alice, '2026-06-03', 12);
    await late(alice, '2026-06-09', 30);
    await late(await emp('Bob', branchB.id), '2026-06-04', 7);
    await emp('Cara', branchA.id);
  });

  test.afterAll(async () => {
    await cleanupE2eRecords();
  });

  test('lists people with something to report; the branch filter narrows them', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    await page.goto(`/admin/reports/attendance?${PERIOD}`);
    const row = (tag: string) => page.getByRole('button', { name: name(tag), exact: true });
    await expect(row('Alice')).toBeVisible();
    await expect(row('Bob')).toBeVisible();
    await expect(row('Cara')).toHaveCount(0);

    await page.goto(`/admin/reports/attendance?${PERIOD}&branchId=${ids.branchA}`);
    await expect(page.getByText('มาสาย 1 จาก 2 คน รวม 2 ครั้ง 42 นาที')).toBeVisible();
    await expect(row('Bob')).toHaveCount(0);

    // Everyone else is one press away…
    await page.getByRole('button', { name: 'แสดงทุกคน' }).click();
    await expect(row('Cara')).toBeVisible();
    // …and the filters follow to the next report.
    await page.getByRole('link', { name: 'วันลา' }).click();
    await expect(page).toHaveURL(new RegExp(`/reports/leave\\?.*branchId=${ids.branchA}`));
    await expect(page).toHaveURL(/from=2026-06-01/);
  });

  test('a day, a person and a name can each be opened up', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto(`/admin/reports/attendance?${PERIOD}&branchId=${ids.branchA}`);
    const alice = page.getByRole('button', { name: name('Alice'), exact: true });

    // Keyboard opens the person: each late day with its minutes.
    await alice.focus();
    await page.keyboard.press('Enter');
    await expect(alice).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('พ. 3 มิ.ย. · สาย 12 นาที')).toBeVisible();
    await expect(page.getByText('อ. 9 มิ.ย. · สาย 30 นาที')).toBeVisible();

    // One bar shows that day only.
    await page.getByRole('button', { name: 'พ. 3 มิ.ย.: 1 คน' }).click();
    await expect(page.getByRole('heading', { name: 'มาสาย พ. 3 มิ.ย.' })).toBeVisible();
    await expect(page.getByText('อ. 9 มิ.ย. · สาย 30 นาที')).toHaveCount(0);
    await page.getByRole('button', { name: 'ดูทั้งช่วง' }).click();

    // Search finds someone with nothing to report, and the download follows it.
    await page.getByLabel('ค้นหาชื่อพนักงาน').fill('CARA');
    await expect(page.getByRole('button', { name: name('Cara'), exact: true })).toBeVisible();
    await expect(alice).toHaveCount(0);
    await page.getByRole('button', { name: 'ดาวน์โหลด' }).click();
    const excel = page.getByRole('link', { name: /Excel/ });
    await expect(excel).toHaveAttribute('href', /\/attendance\/export\?.*q=CARA.*format=xlsx/);
    const [download] = await Promise.all([page.waitForEvent('download'), excel.click()]);
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  });

  test('a custom range is picked straight from the month control', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto(`/admin/reports/attendance?${PERIOD}&branchId=${ids.branchA}`);
    await page.getByRole('button', { name: /กำหนดเอง/ }).click();
    const dialog = page.getByRole('dialog', { name: 'เลือกช่วงวันที่' });
    await dialog.getByRole('gridcell', { name: '09/06/2569' }).click();
    await dialog.getByRole('gridcell', { name: '03/06/2569' }).click(); // backwards is fine
    await expect(page).toHaveURL(/from=2026-06-03&to=2026-06-09|to=2026-06-09.*from=2026-06-03/);
    await expect(page.getByText('มาสาย 1 จาก 2 คน รวม 2 ครั้ง 42 นาที')).toBeVisible();
  });
});
