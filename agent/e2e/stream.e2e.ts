import { readFileSync } from 'node:fs';
import { chromium, expect, test } from '@playwright/test';
import { KEY } from './fake-youtube.mjs';

test('owner is told that a stream is live and shares it with the agent', async ({ baseURL }) => {
  // The picture of the shared tab is real. Only Google's speech recognition is replaced, because it needs their servers.
  const browser = await chromium.launch({ channel: 'chromium', args: ['--auto-select-tab-capture-source-by-title=Pretend stream', '--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', { value: { brands: [{ brand: 'Google Chrome', version: '140' }] } });
    const said = ['دوستو آج مارکیٹ اچھی ہے', 'یہاں سے بائے کر سکتے ہیں', 'میں نے بائے کر دیا'];
    class Stand { lang = ''; onresult: ((e: unknown) => void) | null = null; onend: (() => void) | null = null;
      start(track: MediaStreamTrack) { if (track?.kind !== 'audio') throw new Error('The microphone must not be used'); said.splice(0).forEach((transcript, i) => setTimeout(() => this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript, confidence: 0.9 } }] }), 500 + i * 8000)); }
      abort() { setTimeout(() => this.onend?.(), 0); } }
    Object.assign(window, { SpeechRecognition: Stand });
  });
  const page = await context.newPage();
  await page.goto('/live/');
  await page.getByRole('button', { name: /Create account|Sign in/ }).waitFor();
  if (await page.getByLabel('Repeat password').count()) { await page.getByLabel('Username').fill('owner'); await page.getByLabel(/^Password/).fill('correct horse battery'); await page.getByLabel('Repeat password').fill('correct horse battery'); }
  else { await page.getByLabel('Username').fill('owner'); await page.getByLabel(/^Password/).fill('correct horse battery'); }
  await page.getByRole('button', { name: /Create account|Sign in/ }).click();

  await page.getByRole('textbox', { name: 'YouTube key' }).fill(KEY);
  await page.getByRole('button', { name: 'Save key' }).click();
  await page.getByLabel('Name, @handle or link of the channel').fill('Trade with Pat');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('button', { name: 'Watch Trade with Pat' }).click();
  await expect(page.getByText(/^(Not live|Unknown)$/)).toBeVisible();
  await expect(page.getByLabel('Name, @handle or link of the channel')).toHaveValue('Bullish Bull Master');
  await fetch('http://127.0.0.1:4103/control', { method: 'POST', body: JSON.stringify({ live: { id: 'abcdefghijk', title: 'Gold live' } }) });
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('button', { name: 'Watch Bullish Bull Master' }).click();
  await expect(page.getByRole('region', { name: 'Bullish Bull Master' }).getByLabel(/While live, follow the stream/)).toBeChecked();
  await expect(page.getByRole('region', { name: 'Trade with Pat' }).getByText('Live now')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the stream' })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=abcdefghijk');

  const stream = await context.newPage();
  const picture = readFileSync('apps/api/tests/fixtures/btc-two-plans.jpg').toString('base64');
  await stream.setContent(`<title>Pretend stream</title><body style="margin:0;background:#000"><img style="width:100vw;height:100vh;object-fit:contain" src="data:image/jpeg;base64,${picture}"><script>const a=new AudioContext(),o=a.createOscillator();o.connect(a.destination);o.start()</script>`);
  await page.bringToFront();
  await page.getByRole('button', { name: 'Share the stream' }).click();
  const reader = page.getByRole('region', { name: 'Read the stream' });
  await expect(reader.getByText('Box read, no entry yet').or(reader.getByText('New trade found'))).toBeVisible({ timeout: 45_000 });
  // Talking about a buy is no trade. Saying it was done is one, with the prices of the box.
  await expect(reader.getByText('Sent as a signal').or(reader.getByText('New trade found')).first()).toBeVisible({ timeout: 40_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/live.png`, fullPage: true });
  await reader.getByRole('button', { name: 'Stop reading' }).click();
  await expect(reader.getByRole('button', { name: 'Share the stream' })).toBeVisible();
  await page.getByRole('link', { name: /^Approvals/ }).click();
  await expect(page.getByText('Heard in a live stream').first()).toBeVisible();
  await expect(page.getByRole('main').getByText(/BTC/).first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/live/');
  await expect(page.getByRole('button', { name: 'Share the stream' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/live-phone.png`, fullPage: true });
  await browser.close();
});
