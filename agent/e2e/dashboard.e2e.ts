import { expect, test } from '@playwright/test';
import { TOKEN } from './fake-telegram.mjs';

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

  // Signals: a clear one, one that needs a correction, and an update that could mean either.
  await page.getByRole('link', { name: 'Signal feed' }).click();
  const read = async (text: string, expected: string) => {
    await page.getByLabel('Test a message').fill(text);
    await page.getByRole('button', { name: 'Read message' }).click();
    await expect(page.locator('form').getByRole('status')).toHaveText(expected, { timeout: 12_000 });
  };
  await read('Gold buy now 4320 SL 4315 TP 4325 4330', 'New trade: buy XAUUSD, entry now, 4320, stop 4315, target 4325, 4330');
  await read('Gold is looking bullish today', 'Commentary, no instruction');
  await read('Buy now 1.0850 SL 1.0820 TP 1.0900', 'New trade: buy instrument unclear, entry now, 1.085, stop 1.082, target 1.09');
  await expect(page.getByRole('row')).toHaveCount(3);
  await page.getByRole('link', { name: /Approvals/ }).click();
  await expect(page.getByRole('link', { name: /Approvals/ })).toContainText('1');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('The instrument is not clear.');
  await page.getByLabel('Instrument').fill('eurusd');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/approval.png` });
  await page.getByRole('button', { name: 'Approve with changes' }).click();
  await expect(page.getByText('Nothing is waiting for you.')).toBeVisible();

  await page.getByRole('link', { name: 'Signal feed' }).click();
  await read('Move SL to 4318', 'Move stop to 4318');
  await page.getByRole('link', { name: /Approvals/ }).click();
  await expect(page.getByText('2 open signals match this update.')).toBeVisible();
  await page.getByRole('radio', { name: /XAUUSD/ }).check();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/update.png` });
  await page.getByRole('button', { name: 'Apply to this signal' }).click();
  await expect(page.getByText('Nothing is waiting for you.')).toBeVisible();
  await page.getByRole('link', { name: 'Signal feed' }).click();
  await page.getByLabel('Instrument').fill('xauusd');
  await expect(page.getByRole('row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Buy XAUUSD' }).click();
  await expect(page.getByText('stop 4315 → 4318')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/signals.png`, fullPage: true });
  await page.getByRole('button', { name: 'All messages' }).click();
  await expect(page.getByRole('region', { name: 'Messages' }).getByRole('listitem')).toHaveCount(4);

  // Telegram, against the stand-in on port 4101: connect, allow the channel, receive a signal.
  const channel = { id: -100777, type: 'channel', title: 'VIP signals' };
  const telegram = (updates: object[], members = {}) => page.request.post('http://127.0.0.1:4101/control', { data: { updates, members } });
  // Signing in with an account. Telegram has no stand-in for this, so the answers of the agent's own API are made up here.
  const account = { status: 'NOT_CONFIGURED', detail: '', name: null as string | null, chat: null as object | null, paused: false, lastEventAt: null, step: null as object | null };
  const vip = { id: '-1001', type: 'CHANNEL', title: 'Learning BBM VIP' };
  await page.route('**/api/sources/telegram-account**', async (route) => {
    const path = new URL(route.request().url()).pathname.split('/telegram-account')[1];
    if (path === '/chats') return route.fulfill({ json: { chats: [vip, { id: '-1002', type: 'GROUP', title: 'Trading room' }, { id: '7', type: 'PRIVATE', title: 'Saved Messages' }] } });
    if (path === '/start') account.step = { need: 'CODE', sentTo: 'to your Telegram app' };
    if (path === '/code') account.step = { need: 'PASSWORD', sentTo: '' };
    if (path === '/password') Object.assign(account, { step: null, name: 'Owner', status: 'PAUSED', detail: 'Choose the chat to read' });
    if (path === '/chat') Object.assign(account, { chat: vip, status: 'CONNECTED', detail: 'Reading Learning BBM VIP' });
    return route.fulfill({ json: account });
  });
  await page.getByRole('link', { name: 'Signal sources' }).click();
  const mine = page.getByRole('region', { name: 'Telegram account' });
  await expect(mine.getByLabel('API ID')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/account-start.png` });
  await mine.getByLabel('API ID').fill('12345');
  await mine.getByLabel('API hash').fill('0'.repeat(32));
  await mine.getByLabel('Phone number').fill('+440000000000');
  await mine.getByRole('button', { name: 'Send code' }).click();
  await mine.getByLabel('Code').fill('12345');
  await mine.getByRole('button', { name: 'Continue' }).click();
  await mine.getByLabel('Telegram password').fill('made up');
  await mine.getByRole('button', { name: 'Continue' }).click();
  await mine.getByLabel('Find').fill('bbm');
  await expect(mine.getByRole('listitem')).toHaveCount(1);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/account-choose.png` });
  await mine.getByRole('button', { name: 'Read Learning BBM VIP' }).click();
  await expect(mine.getByText('Connected. Reading Learning BBM VIP')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/account-done.png` });

  await page.getByRole('button', { name: 'Set up a bot' }).click();
  await page.getByLabel('Bot token').fill(`1234567:${'x'.repeat(35)}`);
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('Telegram did not accept the bot token. Nothing was changed.');
  await page.getByLabel('Bot token').fill(TOKEN);
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByText('Connected. Reading as @agent_test_bot')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sources-new.png` });
  await telegram([{ my_chat_member: { chat: channel, new_chat_member: { status: 'administrator' } } }], { [channel.id]: 'administrator' });
  await page.getByRole('button', { name: 'Allow' }).click();
  await expect(page.getByText('Waiting for the first message')).toBeVisible();
  await telegram([{ channel_post: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: channel, text: 'Silver sell now 48.20 SL 48.90 TP 47.10' } }]);
  await expect(page.getByText('Last message')).toBeVisible();
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText('The bot is an administrator of VIP signals')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sources.png` });
  await page.getByRole('link', { name: 'Signal feed' }).click();
  await page.getByLabel('Source').selectOption('TELEGRAM');
  await page.getByRole('button', { name: 'Sell XAGUSD' }).click();
  await expect(page.getByText('From VIP signals.')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/telegram-signal.png`, fullPage: true });

  // A chart picture becomes one plan for each side, shown next to the picture.
  await page.getByLabel('Chart picture').setInputFiles(process.env.CHART ?? 'apps/api/tests/fixtures/btc-two-plans.jpg');
  await page.getByRole('button', { name: 'Read message' }).click();
  await expect(page.getByRole('status').getByText('New trade: sell BTCUSD')).toBeVisible({ timeout: 30_000 });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chart-test.png` });
  await page.getByRole('link', { name: 'Approvals' }).click();
  const plan = page.getByRole('article', { name: 'BUY BTCUSD' });
  await expect(plan.getByText('Conditions on the chart:')).toBeVisible();
  await expect.poll(() => plan.getByRole('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(500);
  if (process.env.SHOTS) await plan.screenshot({ path: `${process.env.SHOTS}/chart-approval.png` });

  // The AI reader cannot be turned on without a key.
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('button', { name: 'Check and turn on' })).toBeDisabled();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/settings.png`, fullPage: true });

  // A second window sees the emergency stop without reloading.
  const other = await browser.newPage({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 } });
  await other.goto('/logs/');
  await expect(other.getByText('Risk limits changed: maxCombinedRiskPct')).toBeVisible();
  await page.getByRole('button', { name: 'Emergency stop' }).click();
  await expect(other.getByText('Emergency stop is active. No new trades can open.')).toBeVisible();
  await expect(other.getByText('Emergency stop activated: new trading is blocked')).toBeVisible();
  expect(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.SHOTS) await other.screenshot({ path: `${process.env.SHOTS}/logs-phone.png` });
  await other.goto('/signals/');
  await expect(other.getByRole('button', { name: 'Buy XAUUSD' })).toBeVisible();
  expect(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.SHOTS) await other.screenshot({ path: `${process.env.SHOTS}/signals-phone.png`, fullPage: true });

  await page.getByRole('button', { name: 'Release emergency stop' }).click();
  await page.getByRole('button', { name: 'Release', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Emergency stop', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to AurumDesk Agent' })).toBeVisible();
  expect(problems).toEqual([]);
});
