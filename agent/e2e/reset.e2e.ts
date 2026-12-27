import { expect, test } from '@playwright/test';

test('owner who forgot the sign-in sets a new one with the reset code', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Forgot username or password?' }).click();
  await page.getByLabel('Reset code').fill('wrong');
  await page.getByLabel('New username').fill('owner');
  await page.getByLabel(/^New password/).fill('correct horse battery');
  await page.getByLabel('Repeat password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Save and sign in' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('This reset code is not right.');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/reset-phone.png`, fullPage: true });
  await page.getByLabel('Reset code').fill('reset-code-for-the-browser-test');
  await page.getByRole('button', { name: 'Save and sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
});
