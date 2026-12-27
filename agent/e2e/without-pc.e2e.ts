import { rmSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('owner with only a phone compares prices and turns on paper trading', async ({ page }) => {
  // The stand-in for MetaTrader 5 stops, as if the PC were off.
  rmSync('test-results/prices.json', { force: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings/');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Paper trading without a PC' }), gold = panel.getByRole('form', { name: 'Gold' });
  await expect(panel.getByText(/Your PC sends/)).toHaveCount(0, { timeout: 25_000 });
  await expect(gold.getByText('Compare now')).toBeVisible({ timeout: 25_000 });
  await gold.getByLabel('Sell price in Exness').fill('5000');
  await gold.getByLabel('Buy price in Exness').fill('5000.2');
  await gold.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByRole('alert')).toContainText('too far from the public gold price');
  await gold.getByLabel('Sell price in Exness').fill('4,319.90');
  await gold.getByLabel('Buy price in Exness').fill('4,320.10');
  await gold.getByRole('button', { name: 'Save' }).click();
  await expect(gold.getByText('Difference +2')).toBeVisible();
  await panel.getByRole('button', { name: 'Turn on' }).click();
  await expect(panel.getByText('Turned on.')).toBeVisible();
  await expect(gold.getByText('4319.9 / 4320.1')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.SHOTS) await panel.screenshot({ path: `${process.env.SHOTS}/estimate-phone.png` });
  await page.goto('/');
  const chart = page.getByRole('region', { name: 'Live candles' });
  await page.getByRole('region', { name: 'Buy and sell areas' }).getByRole('button', { name: /Gold/ }).click();
  await expect(chart.getByText(/Estimated Exness prices/)).toBeVisible({ timeout: 20_000 });
  if (process.env.SHOTS) await chart.screenshot({ path: `${process.env.SHOTS}/estimate-chart.png` });

  // A fixed size in lots.
  await page.goto('/risk/');
  await page.getByLabel('Lots for XAUUSD').fill('0.02');
  await page.getByLabel('Lots for BTCUSD').fill('0.03');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.getByText('Risk limits saved.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Limits in force' })).toContainText('XAUUSD size0.02 lots');
  await page.getByLabel('Account balance (USD)').fill('10000');
  await expect(page.getByRole('region', { name: 'Position size' })).toContainText('0.02 lots');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/lots-phone.png`, fullPage: true });
});
