import { DEFAULT_RISK, type EstimateView } from '@agent/shared';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startFakeMarket } from '../../../e2e/fake-market.mjs';
import { buildApp } from '../src/app.js';
import { SignalEngine } from '../src/signals/engine.js';
import { client, ownerClient, startApp, testConfig } from './helpers.js';
import { StandInLink } from './price-link.js';

// The public prices come from a stand-in. The owner reads Exness prices 2 dollars above it for gold and 60 below for Bitcoin.
let ctx: Awaited<ReturnType<typeof startApp>>, market: Awaited<ReturnType<typeof startFakeMarket>>, app: Awaited<ReturnType<typeof buildApp>>, api: ReturnType<typeof client>, engine: SignalEngine, cookie: string, n = 0;
const restart = async () => { await app?.close(); app = await buildApp({ config: testConfig({ MARKET_DATA_URL: market.url, GOLD_PRICE_URL: market.url }), db: ctx.db, bus: ctx.bus, estimateEveryMs: 25 }); api = client(app, cookie); };
beforeAll(async () => {
  market = await startFakeMarket();
  ctx = await startApp();
  ({ cookie } = await ownerClient(ctx.app));
  engine = new SignalEngine(ctx.db, ctx.bus);
  await ctx.db.query("UPDATE settings SET mode='DEMO_AUTO', new_trading_enabled=true, risk=$1", [{ ...DEFAULT_RISK, telegramRetest: false }]);
  await restart();
});
afterAll(async () => { await app.close(); await ctx.close(); market.close(); });

const view = async () => (await api('GET', '/api/estimate')).body as EstimateView;
const until = (what: () => Promise<unknown>) => expect.poll(what, { timeout: 5000, interval: 30 });
const send = async (text: string) => { await engine.ingest({ source: 'TELEGRAM', channelId: 'vip', channel: 'VIP', externalId: String(++n), text, occurredAt: new Date() }); await engine.drain(); };
const list = async (state: string) => (await api('GET', `/api/positions?state=${state}`)).body.positions;
const logs = async (event: string) => (await ctx.db.query('SELECT message FROM audit_logs WHERE event = $1 ORDER BY id', [event])).rows.map((r) => r.message as string);
const gold = { instrument: 'XAUUSD', bid: 4319.9, ask: 4320.1 };

it('needs a sensible comparison before it can be turned on', async () => {
  expect((await client(app)('GET', '/api/estimate')).status).toBe(401);
  expect((await api('PUT', '/api/estimate', { enabled: true, balance: 10_000 })).status).toBe(409);
  await until(async () => (await view()).markets.map((m) => m.state)).toEqual(['CHECK', 'CHECK']);
  expect((await api('POST', '/api/estimate/check', { ...gold, bid: 60_000, ask: 60_001 })).body.error).toMatch(/too far from the public gold price/);
  expect((await api('POST', '/api/estimate/check', { ...gold, ask: 4319 })).status).toBe(400);
  expect((await api('POST', '/api/estimate/check', { ...gold, ask: 4350 })).body.error).toMatch(/too far/);
  // While the price runs, nobody knows which one the owner saw.
  market.state.gold = 4322;
  await new Promise((r) => setTimeout(r, 150));
  expect((await api('POST', '/api/estimate/check', gold)).body.error).toMatch(/calmer moment/);
  market.state.gold = 4318;
  await until(async () => (await api('POST', '/api/estimate/check', gold)).status).toBe(200);
  expect((await api('PUT', '/api/estimate', { enabled: true })).body.error).toMatch(/simulated money/);
  const { body } = await api('PUT', '/api/estimate', { enabled: true, balance: 10_000 });
  expect(body).toMatchObject({ enabled: true, needsBalance: false, exness: false });
  expect(body.markets[0]).toMatchObject({ state: 'OK', bid: 4319.9, ask: 4320.1, check: { difference: 2 } });
  expect(body.markets[1]).toMatchObject({ state: 'CHECK', bid: null });
});

it('shows the public candles at the estimated price', async () => {
  const { markets } = (await api('GET', '/api/market?interval=15m')).body, [g, b] = markets;
  expect(g).toMatchObject({ name: 'Gold', exact: true });
  expect(g.candles.at(-1)[4] + g.shift).toBeCloseTo(4319.9, 1);
  expect(b.shift).toBeUndefined();
});

it('opens and closes a paper trade at estimated prices, never a demo order', async () => {
  await ctx.db.query('UPDATE settings SET demo_orders = true');
  await send('Gold buy now 4320 SL 4315 TP 4329.5 4340');
  await until(() => list('open')).toMatchObject([{ name: 'XAUUSD', estimated: true, direction: 'BUY', volumeOpen: 0.02, entryPrice: 4320.2, stopLoss: 4311.1 }]);
  expect((await ctx.db.query("SELECT 1 FROM orders WHERE environment = 'DEMO'")).rowCount).toBe(0);
  expect(await logs('DEMO_NOT_TRADED')).toEqual([]);
  // Without prices nobody would watch the stop.
  expect((await api('PUT', '/api/estimate', { enabled: false })).status).toBe(409);
  // A single wrong number is ignored.
  market.state.goldOnce = 3000;
  await until(async () => market.state.goldOnce).toBeUndefined();
  await new Promise((r) => setTimeout(r, 100));
  expect(await list('closed')).toEqual([]);
  await until(async () => (await view()).markets[0]!.bid).toBe(4319.9);
  market.state.gold = 4308;
  await until(async () => (await list('closed')).map((p: { closeReason: string }) => p.closeReason)).toEqual(['STOP']);
  market.state.gold = 4318;
});

it('waits for a comparison of the market, and for a new one when it is too old', async () => {
  await send('BTC buy now 60000 SL 59700 TP 60500 61000');
  await until(() => logs('PAPER_WAITS')).toContainEqual(expect.stringMatching(/Compare the price of BTCUSD/));
  await ctx.db.query("UPDATE price_checks SET checked_at = now() - interval '73 hours'");
  await restart();
  await send('Gold buy now 4320 SL 4313 TP 4332 4345');
  await until(() => logs('PAPER_WAITS')).toContainEqual(expect.stringMatching(/is too old/));
  expect(await list('open')).toEqual([]);
  await until(async () => (await api('POST', '/api/estimate/check', { instrument: 'BTCUSD', bid: 59_985, ask: 59_995 })).status).toBe(200);
  await restart();
  await until(async () => (await list('open')).map((p: { name: string }) => p.name)).toEqual(['BTCUSD']);
});

it('says so when prices were missing while a trade was open', async () => {
  await app.close();
  await ctx.db.query("UPDATE quotes SET at = now() - interval '40 minutes'");
  await restart();
  await until(() => logs('PAPER_PRICES_MISSED')).toEqual([expect.stringMatching(/no prices of BTCUSD for 40 minutes/)]);
});

it('leaves new trades to real Exness prices as soon as they arrive, and still ends its own', async () => {
  const link = new StandInLink(() => app);
  link.price('XAUUSDm', 4319.8, 4320).price('BTCUSDm', 60000, 60010).price('EURUSDm', 1.085, 1.0851);
  // The gold signal that waited for a new comparison is now traded at the real price.
  await restart();
  await link.deliver(); await link.deliver(); await link.deliver();
  expect((await view()).exness).toBe(true);
  await ctx.db.query("UPDATE settings SET demo_orders = false");
  // A signal is looked at again after five seconds.
  await expect.poll(async () => { await link.deliver(); return (await list('open')).map((p: { symbol: string; estimated: boolean }) => [p.symbol, p.estimated]).sort(); }, { timeout: 9000, interval: 200 }).toEqual([['BTCUSD', true], ['XAUUSDm', false]]);
  market.state.bitcoin = 59_600;
  await until(async () => (await list('closed')).some((p: { name: string }) => p.name === 'BTCUSD')).toBe(true);
}, 20_000);

it('ignores a closed market', async () => {
  market.state.goldAt = Date.now() - 3_600_000;
  await until(async () => (await view()).markets[0]!.state).toBe('CLOSED');
  expect((await api('POST', '/api/estimate/check', gold)).body.error).toMatch(/closed/);
});
