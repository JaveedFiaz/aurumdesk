import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { Redis } from 'ioredis';
import pg from 'pg';
import { TOKEN } from './fake-telegram.mjs';

test.use({ viewport: { width: 1440, height: 900 } });

test('owner sets up the agent, changes limits and uses the emergency stop', async ({ page, browser }) => {
  const problems: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('status of 4') && !m.location().url.includes('tradingview')) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));

  // The chart is TradingView's own page. Here an empty page stands in for it, unless pictures are wanted.
  if (!process.env.SHOTS) await page.context().route('https://www.tradingview-widget.com/**', (r) => r.fulfill({ contentType: 'text/html', body: 'chart stand-in' }));
  await page.goto('/');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel(/^Password/).fill('correct horse battery');
  await page.getByLabel('Repeat password').fill('something else entirely');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('The two passwords do not match.');
  await page.getByLabel('Repeat password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('No account connected')).toHaveCount(3);
  await expect(page.getByRole('listitem').filter({ hasText: 'Background worker' }).filter({ hasText: 'Heartbeat' })).toContainText('Up', { timeout: 25_000 });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/overview.png` });

  // The chart shows OANDA's gold price and follows its controls.
  const chart = page.getByRole('region', { name: 'Market chart' });
  const shown = async () => JSON.parse(decodeURIComponent(new URL((await chart.locator('iframe').getAttribute('src'))!).hash.slice(1)));
  expect(await shown()).toMatchObject({ symbol: 'OANDA:XAUUSD', interval: '15', style: '1', studies: ['STD;EMA'] });
  if (!process.env.SHOTS) await expect(chart.frameLocator('iframe').getByText('chart stand-in')).toBeVisible();
  await chart.getByRole('button', { name: 'Bitcoin' }).click();
  await chart.getByRole('button', { name: '1h' }).click();
  await chart.getByRole('button', { name: 'Show a line' }).click();
  await chart.getByRole('button', { name: 'Moving average' }).click();
  expect(await shown()).toMatchObject({ symbol: 'BITSTAMP:BTCUSD', interval: '60', style: '3', studies: [] });
  await chart.getByRole('button', { name: 'Full screen' }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute('aria-label'))).toBe('Market chart');
  await chart.getByRole('button', { name: 'Full screen' }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();

  // The terminal: live prices, the wheel and the moving candles.
  const ranking = page.getByRole('region', { name: 'Markets' }), candles = page.getByRole('region', { name: 'Live candles' });
  await expect(ranking.getByRole('button')).toHaveCount(8);
  await expect(page.getByRole('img', { name: 'Agent wheel. No signal yet.' })).toBeVisible();
  await expect(candles.getByRole('heading', { name: 'Bitcoin' })).toBeVisible();
  await ranking.getByRole('button', { name: 'Gold token' }).click();
  await candles.getByRole('button', { name: '15m' }).click();
  await expect(candles.getByRole('img', { name: /^Gold token candles, 15m\. Price [\d.,]+\.$/ })).toBeVisible();
  const look = () => candles.locator('canvas').evaluate((c: HTMLCanvasElement) => c.toDataURL());
  const before = await look();
  await expect.poll(look).not.toBe(before);

  // The chart moves like others: drag back in time, zoom with the wheel, and return to now.
  const board = candles.getByRole('group', { name: /^Chart\./ }), now = candles.getByRole('button', { name: 'Now' });
  await board.scrollIntoViewIfNeeded();
  const box = (await board.boundingBox())!, [cx, cy] = [box.x + box.width / 3, box.y + box.height / 3];
  await expect(now).toHaveCount(0);
  const older = page.waitForResponse((r) => r.url().includes('/market/history?id=GOLD&interval=15m') && r.ok());
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 260, cy + 4, { steps: 8 });
  await page.mouse.up();
  await expect(now).toBeVisible();
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 240);
  await board.press('ArrowLeft');
  for (let i = 0; i < 12; i++) await page.mouse.wheel(-900, 0);
  await older;
  await now.click();
  await expect(now).toHaveCount(0);
  await board.press('ArrowUp');
  await expect(now).toBeVisible();
  await board.dblclick({ position: { x: 200, y: 100 } });
  await expect(now).toHaveCount(0);
  await candles.getByRole('button', { name: 'Full screen' }).click();
  await expect.poll(async () => (await candles.boundingBox())!.width).toBe(page.viewportSize()!.width);
  await page.keyboard.press('Escape');
  await expect(candles.getByRole('button', { name: 'Full screen' })).toBeVisible();

  // Areas for every market. A click shows that market.
  const areas = page.getByRole('region', { name: 'Buy and sell areas' });
  await expect(areas.getByRole('button')).toHaveCount(8);
  await areas.getByRole('button', { name: /Bitcoin/ }).click();
  await expect(candles.getByRole('heading', { name: 'Bitcoin' })).toBeVisible();
  await page.getByRole('link', { name: 'Positions', exact: true }).click();
  await expect(page.getByText('No open positions.')).toBeVisible();
  await page.getByRole('link', { name: 'Trade history' }).click();
  await expect(page.getByText('No closed trades yet.')).toBeVisible();

  // Risk limits: a bad combination is explained at the field, a good one survives a reload.
  await page.getByRole('link', { name: 'Risk management', exact: true }).click();
  await page.getByLabel('Combined open risk').fill('0.1');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.locator('#maxCombinedRiskPct-help')).toHaveText('Combined risk cannot be lower than the risk of one trade');
  await expect(page.getByLabel('Combined open risk')).toHaveValue('0.1');
  await page.getByLabel('Combined open risk').fill('0.75');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.getByText('Risk limits saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Combined open risk')).toHaveValue('0.75');
  // The owner's stop distances, a market added to them, and the size they lead to.
  await expect(page.getByLabel('Stop distance for XAUUSD')).toHaveValue('9');
  await expect(page.getByLabel('Stop distance for BTCUSD')).toHaveValue('350');
  await expect(page.getByLabel('Breakeven for XAUUSD')).toHaveValue('10');
  await expect(page.getByLabel('Breakeven for BTCUSD')).toHaveValue('500');
  await page.getByRole('button', { name: 'Add a market' }).click();
  await page.getByRole('textbox', { name: 'Market', exact: true }).last().fill('xagusd');
  await page.getByLabel('Stop distance', { exact: true }).fill('0.6');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.getByLabel('Stop distance for XAGUSD')).toHaveValue('0.6');
  await expect(page.getByLabel('Breakeven for XAGUSD')).toHaveValue('');
  await expect(page.getByText('9, breakeven at +10')).toBeVisible();
  const sizes = page.getByRole('region', { name: 'Position size' });
  await sizes.getByLabel('Account balance (USD)').fill('1000');
  await expect(sizes.getByText('That needs a balance of at least $3,600')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/risk.png`, fullPage: true });
  await sizes.getByLabel('Account balance (USD)').fill('10000');
  await expect(sizes.getByText('0.02 lots')).toBeVisible();
  await sizes.getByLabel('Market').selectOption('BTCUSD');
  await expect(sizes.getByText('0.07 lots')).toBeVisible();
  await expect(sizes.getByText('$24.50')).toBeVisible();

  // Trading cannot be switched on while the mode is "Monitoring only".
  await page.getByRole('switch', { name: 'New trading' }).click();
  await expect(page.getByText(/never places a trade/)).toBeVisible();
  await expect(page.getByRole('switch', { name: 'New trading' })).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('radio', { name: /Monitoring only/ })).toBeChecked();

  // Signals: a clear one, one that needs a correction, and an update that could mean either.
  await page.getByRole('link', { name: 'Live signals' }).click();
  const read = async (text: string, expected: string) => {
    await page.getByLabel('Test a message').fill(text);
    await page.getByRole('button', { name: 'Read message' }).click();
    await expect(page.locator('form').getByRole('status')).toHaveText(expected, { timeout: 12_000 });
  };
  await read('Gold buy now 4320 SL 4315 TP 4335 4345', 'New trade: buy XAUUSD, entry now, 4320, stop 4315, target 4335, 4345');
  await read('Gold is looking bullish today', 'Commentary, no instruction');
  await read('Buy now 1.0850 SL 1.0820 TP 1.0900', 'New trade: buy instrument unclear, entry now, 1.085, stop 1.082, target 1.09');
  await expect(page.getByRole('row')).toHaveCount(3);
  await page.getByRole('link', { name: /^Approvals/ }).click();
  await expect(page.getByRole('link', { name: /^Approvals/ })).toContainText('1');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('The instrument is not clear.');
  await page.getByLabel('Instrument').fill('eurusd');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/approval.png` });
  await page.getByRole('button', { name: 'Approve with changes' }).click();
  await expect(page.getByText('Nothing is waiting for you.')).toBeVisible();

  await page.getByRole('link', { name: 'Live signals' }).click();
  await read('Move SL to 4318', 'Move stop to 4318');
  await page.getByRole('link', { name: /^Approvals/ }).click();
  await expect(page.getByText('2 open signals match this update.')).toBeVisible();
  await page.getByRole('radio', { name: /XAUUSD/ }).check();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/update.png` });
  await page.getByRole('button', { name: 'Apply to this signal' }).click();
  await expect(page.getByText('Nothing is waiting for you.')).toBeVisible();
  await page.getByRole('link', { name: 'Live signals' }).click();
  await page.getByLabel('Instrument').fill('xauusd');
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(page.getByRole('cell', { name: '4311 signal says 4318' })).toBeVisible();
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
  await page.getByRole('link', { name: 'Live signals' }).click();
  await page.getByLabel('Source').selectOption('TELEGRAM');
  await page.getByRole('button', { name: 'Sell XAGUSD' }).click();
  await expect(page.getByText('From VIP signals.')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/telegram-signal.png`, fullPage: true });

  // A chart picture becomes one plan for each side, shown next to the picture.
  await page.getByLabel('Chart picture').setInputFiles(process.env.CHART ?? 'apps/api/tests/fixtures/btc-two-plans.jpg');
  await page.getByRole('button', { name: 'Read message' }).click();
  await expect(page.getByRole('status').getByText('New trade: sell BTCUSD')).toBeVisible({ timeout: 30_000 });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chart-test.png` });
  await page.getByRole('link', { name: /^Approvals/ }).click();
  const plan = page.getByRole('article', { name: 'BUY BTCUSD' });
  await expect(plan.getByText('Conditions on the chart:')).toBeVisible();
  await expect(plan.getByText('60281.2')).toBeVisible(); // 350 below the entry of 60631.2
  await expect(plan.getByText('signal says 60552.4')).toBeVisible();
  await expect.poll(() => plan.getByRole('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(500);
  if (process.env.SHOTS) await plan.screenshot({ path: `${process.env.SHOTS}/chart-approval.png` });

  // The overview shows the oldest waiting decision and can answer it.
  await page.getByRole('link', { name: 'Overview' }).click();
  const waiting = page.getByRole('region', { name: 'Trade approval' });
  await expect(waiting.getByText('2 waiting')).toBeVisible();
  if (process.env.SHOTS) { await page.waitForTimeout(9000); await page.screenshot({ path: `${process.env.SHOTS}/overview-full.png`, fullPage: true }); await page.screenshot({ path: `${process.env.SHOTS}/overview-top.png` }); }
  const journal = page.getByRole('region', { name: 'Decision journal' });
  await expect(page.getByRole('region', { name: 'Verdict' }).getByText('YOU DECIDE')).toBeVisible();
  await journal.getByRole('button', { name: /Sell XAGUSD/ }).click();
  await expect(page.getByRole('region', { name: 'Verdict' }).getByText('12 of 12 passed')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Agent wheel. XAGUSD: sell, 12 of 12 checks passed.' })).toBeVisible();
  await expect(journal.getByRole('button', { name: 'Play' })).toBeVisible();
  await waiting.getByRole('button', { name: 'Reject' }).click();
  await expect(waiting.getByText('1 waiting')).toBeVisible();
  await expect(journal.getByRole('button', { name: /REJECTED.*You rejected this signal/ })).toBeVisible();
  await waiting.getByRole('button', { name: 'Approve' }).click();
  await expect(waiting.getByText('Nothing needs your decision.')).toBeVisible();

  // Nothing is wider than the screen on a phone, a tablet or a small laptop.
  const small = await page.context().newPage();
  for (const [name, width, height] of [['phone', 390, 844], ['tablet', 820, 1180], ['laptop', 1100, 720]] as const) {
    await small.setViewportSize({ width, height });
    for (const path of ['/', '/signals/', '/approvals/', '/positions/', '/history/', '/risk/', '/sources/', '/logs/', '/settings/']) {
      await small.goto(path);
      await expect(small.getByRole('main').getByRole('heading', { level: 1 })).toBeAttached();
      expect(await small.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} at ${width}`).toBe(true);
      if (process.env.SHOTS && (path === '/' || name === 'phone')) { if (path === '/') await small.waitForTimeout(6000); await small.screenshot({ path: `${process.env.SHOTS}/${name}${path.replaceAll('/', '-')}.png`, fullPage: true }); }
    }
  }
  // Recorded trades, written straight to the test database to have a history without waiting for one.
  const db = new pg.Client(process.env.TEST_DATABASE_URL ?? 'postgres://agent:agent@127.0.0.1:55432/agent_test');
  await db.connect();
  await db.query(`WITH i AS (INSERT INTO instruments (broker, symbol) VALUES ('test','XAUUSD') RETURNING id)
    INSERT INTO positions (environment, instrument_id, direction, volume_opened, volume_open, entry_price, stop_loss, take_profit, realized_pnl, opened_at, closed_at)
    SELECT 'PAPER', i.id, 'BUY', 0.02, CASE WHEN n = 5 THEN 0.02 ELSE 0 END, 4320, 4311, '{4335}', CASE n WHEN 1 THEN 30 WHEN 2 THEN -18 WHEN 3 THEN 12 WHEN 4 THEN 8 ELSE 0 END, now() - interval '1 day', CASE WHEN n < 5 THEN now() - (6 - n) * interval '1 hour' END
    FROM i, generate_series(1, 5) n`);
  await db.query("UPDATE settings SET daily_lock_until = now() + interval '1 hour'");
  await small.setViewportSize({ width: 1440, height: 900 });
  await small.goto('/history/');
  await expect(small.getByRole('row')).toHaveCount(5);
  await expect(small.getByText('75%')).toBeVisible();
  await expect(small.getByText('+32.00').first()).toBeVisible();
  await expect(small.getByRole('img', { name: 'Total result after each closed trade' })).toBeVisible();
  if (process.env.SHOTS) await small.screenshot({ path: `${process.env.SHOTS}/history-trades.png`, fullPage: true });
  await small.goto('/positions/');
  await expect(small.getByText('1 of 2 allowed trades open.')).toBeVisible();
  await expect(small.getByRole('row')).toHaveCount(2);

  await small.setViewportSize({ width: 390, height: 844 });
  await small.getByRole('button', { name: 'Open menu' }).click();
  await small.getByRole('dialog', { name: 'Menu' }).getByRole('link', { name: 'Positions' }).click();
  await expect(small.getByRole('heading', { name: 'Positions', level: 1 })).toBeVisible();
  await expect(small.getByRole('dialog', { name: 'Menu' })).toBeHidden();
  await small.close();

  // The daily loss lock: shown everywhere, and only released after the day has ended.
  await page.reload();
  await expect(page.getByText('Daily loss limit reached. New trading is locked.')).toBeVisible();
  await page.getByRole('link', { name: 'See Risk management' }).click();
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('has not ended yet');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/lock.png` });
  await db.query("UPDATE settings SET daily_lock_until = now() - interval '1 second'");
  // The open trade above has an instrument without contract details, so the agent would rightly refuse to add another.
  await db.query('UPDATE positions SET volume_open = 0, closed_at = now() WHERE closed_at IS NULL');
  await db.end();
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText('New trading is locked.')).toBeHidden();
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('region', { name: 'Decision journal' }).getByRole('button', { name: /XAGUSD/ })).toBeVisible();

  // A flood of events, as after a long outage, does not flood the agent with requests.
  let asked = 0;
  const count = (r: { url(): string }) => { if (r.url().includes('/api/')) asked++; };
  page.on('request', count);
  const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379');
  for (let i = 0; i < 300; i++) { await redis.publish('agent:events', JSON.stringify({ from: 'test', event: { type: 'signals' } })); await new Promise((r) => setTimeout(r, 5)); }
  redis.disconnect();
  await page.waitForTimeout(1200);
  page.off('request', count);
  expect(asked).toBeGreaterThan(3);
  expect(asked).toBeLessThan(40);

  // A phone can add the dashboard to its home screen.
  const manifest = await (await page.request.get('/manifest.webmanifest')).json();
  expect(manifest.display).toBe('standalone');
  for (const i of manifest.icons) expect((await page.request.get(i.src)).headers()['content-type']).toBe('image/png');

  // The AI reader cannot be turned on without a key.
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('button', { name: 'Check and turn on' })).toBeDisabled();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/settings.png`, fullPage: true });

  // Paper trading. The real program for the PC runs against a stand-in for MetaTrader 5, whose price this test sets.
  const price = (gold: number) => writeFileSync('test-results/prices.json', JSON.stringify({ XAUUSDm: gold, BTCUSDm: 60000, EURUSDm: 1.085 }));
  const link = page.getByRole('region', { name: 'Exness prices' }), paper = page.getByRole('region', { name: 'Paper account' });
  await expect(link.getByText('Not connected')).toBeVisible();
  const file = await page.request.get('/api/exness/program');
  expect(file.headers()['content-disposition']).toContain('exness-on.bat');
  price(4319.8);
  await expect(link.getByText('Prices from Exness-MT5Trial9')).toBeVisible({ timeout: 20_000 });
  await expect(paper.getByText('Started with $10,000.00')).toBeVisible();
  await paper.getByLabel('Slippage (% of the spread)').fill('0');
  await paper.getByRole('button', { name: 'Save costs' }).click();
  await expect(paper.getByText('Costs saved.')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/settings-linked.png`, fullPage: true });
  // Orders on the demo account: a stand-in here, never a broker.
  const demoPanel = page.getByRole('region', { name: 'Exness demo orders' });
  await demoPanel.getByRole('button', { name: 'Turn on demo orders' }).click();
  await expect(demoPanel.getByText('Demo account equity: $10,000.00')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Backups' }).getByText('saved on your PC')).toBeVisible({ timeout: 20_000 });
  expect((await (await page.request.get('/api/backup/file')).body()).subarray(0, 8).toString()).toBe('AURUMBK1');
  const alerts = page.getByRole('region', { name: 'Phone alerts' });
  await expect(alerts.getByRole('button', { name: 'Turn on for this device' })).toBeEnabled();
  expect(await page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); return !!(await navigator.serviceWorker.ready).active; })).toBe(true);
  await page.getByRole('radio', { name: /Demo auto trading/ }).click();
  await expect(page.getByRole('radio', { name: /Demo auto trading/ })).toBeChecked();
  await page.getByRole('switch', { name: 'New trading' }).click();
  await expect(page.getByRole('switch', { name: 'New trading' })).toHaveAttribute('aria-checked', 'true');
  await telegram([{ channel_post: { message_id: 50, date: Math.floor(Date.now() / 1000), chat: channel, text: 'Gold buy now 4320 SL 4315 TP 4329 4345' } }]);
  await page.getByRole('link', { name: 'Positions', exact: true }).click();
  const trade = page.getByRole('region', { name: 'Open positions' }).getByRole('row', { name: /XAUUSD/ });
  await expect(trade).toContainText('4311', { timeout: 20_000 });
  price(4323.5);
  await expect(trade).toContainText('+$7.00');
  // The same trade on the demo account, with the result MetaTrader reports.
  const twin = page.getByRole('region', { name: 'Exness demo positions' }).getByRole('row', { name: /XAUUSD/ });
  await expect(twin).toContainText('4311', { timeout: 10_000 });
  await expect(twin).toContainText('+$7.00');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/positions-live.png` });
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('region', { name: 'Live candles' }).getByText('Live from your Exness demo account.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Market chart' })).toHaveCount(0);
  await ranking.getByRole('button', { name: 'Gold' }).click();
  await candles.scrollIntoViewIfNeeded();
  // More than one flat colour: the candles are really drawn.
  await expect.poll(() => candles.locator('canvas').evaluate((c: HTMLCanvasElement) => new Set(new Uint32Array(c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.buffer)).size)).toBeGreaterThan(20);
  if (process.env.SHOTS) { await page.waitForTimeout(1500); await page.screenshot({ path: `${process.env.SHOTS}/candles-exness.png` }); }
  await expect(page.getByRole('region', { name: 'Account', exact: true })).toContainText('$10,007.00');
  // The box of the trade moves with the candles. Its label is a filled tag in this green.
  const surface = candles.locator('canvas'), tagged = () => surface.evaluate((c: HTMLCanvasElement) => new Uint32Array(c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.buffer).filter((x) => x === 0xffa0f03d).length);
  await expect.poll(tagged).toBeGreaterThan(800);
  const swipe = async (dx: number) => { const b = (await surface.boundingBox())!, x = b.x + b.width / 2 - dx / 2, y = b.y + b.height * 0.3; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y, { steps: 8 }); await page.waitForTimeout(120); await page.mouse.up(); await page.waitForTimeout(400); };
  await swipe(-160);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/swipe-left.png` });
  expect(await tagged()).toBeGreaterThan(800);
  await swipe(160); await swipe(160);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/swipe-right.png` });
  await swipe(400);
  expect(await tagged()).toBeLessThan(300);
  await candles.getByRole('button', { name: 'Now' }).click();
  await expect.poll(tagged).toBeGreaterThan(800);
  // An open trade does not make the page wider than a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  if (process.env.SHOTS) { await page.getByRole('region', { name: 'Markets' }).getByRole('button', { name: 'Gold' }).click(); await page.waitForTimeout(3000); await page.screenshot({ path: `${process.env.SHOTS}/overview-exness.png`, fullPage: true }); await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(1500); await page.screenshot({ path: `${process.env.SHOTS}/phone-exness.png`, fullPage: true }); await page.setViewportSize({ width: 1440, height: 900 }); }
  price(4329);
  await page.getByRole('link', { name: 'Positions', exact: true }).click();
  await expect(trade).toContainText('4345');
  await expect(trade).not.toContainText('4329,');
  await trade.getByRole('button', { name: 'Close' }).click();
  await trade.getByRole('button', { name: 'Close now?' }).click();
  await expect(page.getByText('No open positions.')).toBeVisible();
  await expect(page.getByText('Nothing is open on the demo account.')).toBeVisible({ timeout: 25_000 });
  await page.getByRole('link', { name: 'Trade history' }).click();
  await expect(page.getByRole('region', { name: 'Exness demo history' }).getByRole('row', { name: /XAUUSD/ })).toContainText('+$18.00');
  await expect(page.getByRole('row', { name: /XAUUSD/ }).first()).toContainText('Closed by you');
  await expect(page.getByRole('row', { name: /XAUUSD/ }).first()).toContainText('+$18.00');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/history-paper.png`, fullPage: true });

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
  await expect(other.getByRole('button', { name: 'Buy XAUUSD' }).first()).toBeVisible();
  expect(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.SHOTS) await other.screenshot({ path: `${process.env.SHOTS}/signals-phone.png`, fullPage: true });

  await page.getByRole('button', { name: 'Release emergency stop' }).click();
  await page.getByRole('button', { name: 'Release', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Emergency stop', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to AurumDesk Agent' })).toBeVisible();
  expect(problems).toEqual([]);
});
