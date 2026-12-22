import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';

/**
 * Employees are found by face: the list opens on photo cards, and a person's
 * page leads with their photo, which is edited outside the <form> it saves with.
 */
test.describe('Employee photos', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  test('list opens on cards; switching view keeps the filter', async ({ page }) => {
    await page.goto('/admin/employees?status=active');
    const views = page.getByRole('navigation', { name: 'มุมมอง' });
    await expect(views.getByRole('link', { name: 'รูปใหญ่' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.getByRole('table')).toHaveCount(0);

    await views.getByRole('link', { name: 'รายการ' }).click();
    await expect(page.getByRole('table')).toBeVisible();
    await expect(page).toHaveURL(/status=active.*view=list/);

    // Searching from the list view stays in the list view.
    await page.getByPlaceholder(/ค้นหา/).fill('zzz-nobody');
    await page.getByPlaceholder(/ค้นหา/).press('Enter');
    await expect(page.getByText('ไม่พบพนักงานที่ตรงกับตัวกรอง')).toBeVisible();
    await expect(page).toHaveURL(/view=list/);
  });

  test('picking a photo on the profile stages it for the form below', async ({ page }) => {
    // Storage is stubbed: this is about the photo reaching the form it sits
    // outside of, not about the bucket.
    await page.route('**/storage/v1/object/attendance-photos/**', (route) =>
      route.fulfill({ json: { Key: 'stub', Id: 'stub' } }),
    );
    await page.goto('/admin/employees');
    await page.locator('main a[href$="/edit"]').first().click();
    await page.waitForURL(/\/admin\/employees\/[^/]+\/edit/);
    await expect(page.locator('#employee-photo-file')).toBeAttached();

    const submitted = () =>
      page.evaluate(() => {
        const form = document.getElementById('employee-form') as HTMLFormElement;
        return new FormData(form).getAll('photoKey');
      });
    expect(await submitted()).toHaveLength(1);

    await page
      .locator('#employee-photo-file')
      .setInputFiles(join(import.meta.dirname, 'fixtures', 'selfie.png'));
    // Unsaved, or replaced in place when this admin had uploaded the last one.
    await expect(page.getByText(/ยังไม่ได้บันทึก|เปลี่ยนรูปแล้ว/)).toBeVisible();
    const id = new URL(page.url()).pathname.split('/').at(-2);
    expect(await submitted()).toEqual([
      expect.stringMatching(new RegExp(`/employee-photos/${id}\\.jpg$`)),
    ]);

    await page.getByRole('button', { name: 'ดูรูปขนาดใหญ่' }).click();
    await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
  });
});
