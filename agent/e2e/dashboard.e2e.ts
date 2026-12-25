import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1440, height: 900 } });

test('owner sets up the agent, changes limits and uses the emergency stop', async ({ page, browser }) => {
  const problems: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('status of 4')) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));

  await page.goto('/');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel(/^Password/).fill('correct horse battery');
  await page.getByLabel('Repeat password').fill('something else entirely');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('The two passwords do not match.');
  await page.getByLabel('Repeat password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('No account connected')).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Background worker' }).filter({ hasText: 'Heartbeat' })).toContainText('Up', { timeout: 25_000 });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/overview.png` });

  // Risk limits: a bad combination is explained at the field, a good one survives a reload.
  await page.getByRole('link', { name: 'Risk limits' }).click();
  await page.getByLabel('Combined open risk').fill('0.1');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.locator('#maxCombinedRiskPct-help')).toHaveText('Combined risk cannot be lower than the risk of one trade');
  await expect(page.getByLabel('Combined open risk')).toHaveValue('0.1');
  await page.getByLabel('Combined open risk').fill('0.75');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.getByText('Risk limits saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Combined open risk')).toHaveValue('0.75');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/risk.png` });

  // Trading cannot be switched on before an engine exists.
  await page.getByRole('switch', { name: 'New trading' }).click();
  await expect(page.getByText(/no execution engine yet/)).toBeVisible();
  await expect(page.getByRole('switch', { name: 'New trading' })).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: /Demo auto trading/ }).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('no execution engine yet');
  await expect(page.getByRole('radio', { name: /Monitoring only/ })).toBeChecked();

  // A second window sees the emergency stop without reloading.
  const other = await browser.newPage({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 } });
  await other.goto('/logs/');
  await expect(other.getByText('Risk limits changed: maxCombinedRiskPct')).toBeVisible();
  await page.getByRole('button', { name: 'Emergency stop' }).click();
  await expect(other.getByText('Emergency stop is active. No new trades can open.')).toBeVisible();
  await expect(other.getByText('Emergency stop activated: new trading is blocked')).toBeVisible();
  expect(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.SHOTS) await other.screenshot({ path: `${process.env.SHOTS}/logs-phone.png` });

  await page.getByRole('button', { name: 'Release emergency stop' }).click();
  await page.getByRole('button', { name: 'Release', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Emergency stop', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to AurumDesk Agent' })).toBeVisible();
  expect(problems).toEqual([]);
});
