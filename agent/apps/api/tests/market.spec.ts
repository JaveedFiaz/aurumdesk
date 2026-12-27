import type { MarketView } from '@agent/shared';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startFakeMarket } from '../../../e2e/fake-market.mjs';
import { MarketFeed } from '../src/market.js';
import { client, ownerClient, startApp, testConfig } from './helpers.js';

let market: Awaited<ReturnType<typeof startFakeMarket>>;
beforeEach(async () => { market = await startFakeMarket(); });
afterEach(() => market.close());

it('serves live candles to signed-in users only', async () => {
  const ctx = await startApp({ env: { MARKET_DATA_URL: market.url } });
  try {
    expect((await client(ctx.app)('GET', '/api/market')).status).toBe(401);
    const { api } = await ownerClient(ctx.app);
    const { status, body } = await api('GET', '/api/market?interval=15m');
    expect(status).toBe(200);
    const { markets } = body as MarketView;
    expect(markets.map((m) => m.id)).toEqual(['GOLD', 'BTC', 'ETH', 'EUR', 'SOL', 'BNB', 'XRP', 'ADA']);
    expect(markets[0]).toMatchObject({ instrument: 'XAUUSD', exact: false });
    for (const { candles } of markets) {
      expect(candles).toHaveLength(120);
      expect(candles.every(([t, o, h, l, c], i) => l <= Math.min(o, c) && h >= Math.max(o, c) && (i === 0 || t - candles[i - 1]![0] === 900_000))).toBe(true);
    }
    expect((await api('GET', '/api/market?interval=2d')).status).toBe(400);
    const tail = (await api('GET', '/api/market?interval=15m&tail=4')).body as MarketView;
    expect(tail.markets.map((m) => m.candles.length)).toEqual(Array(8).fill(4));

    // Older candles for a chart that is moved back.
    const first = markets[1]!.candles[0]![0], old = await api('GET', `/api/market/history?id=BTC&interval=15m&before=${first}`);
    expect(old.body.candles).toHaveLength(500);
    expect(old.body.candles.at(-1)[0]).toBe(first - 900_000);
    expect((await api('GET', `/api/market/history?id=NONE&interval=15m&before=${first}`)).status).toBe(404);
    expect((await api('GET', '/api/market/history?id=BTC&interval=15m&before=x')).status).toBe(400);

    // The areas of every market, worked out once.
    expect((await client(ctx.app)('GET', '/api/market/areas')).status).toBe(401);
    const asked = market.state.requests.length, [plan] = await Promise.all([api('GET', '/api/market/areas'), api('GET', '/api/market/areas')]);
    expect(plan.body.source).toBe('BINANCE');
    expect(plan.body.markets.map((m: { id: string }) => m.id)).toEqual(markets.map((m) => m.id));
    expect(market.state.requests.length - asked).toBe(24);
    for (const m of plan.body.markets) for (const z of m.areas) expect(z.side === 'BUY' ? z.stop < z.low : z.stop > z.high).toBe(true);
  } finally { await ctx.close(); }
});

it('asks once for many dashboards, then only for the newest candles', async () => {
  const feed = new MarketFeed(market.url, 0);
  const [a, b] = await Promise.all([feed.view('1m'), feed.view('1m')]);
  expect(a).toBe(b);
  expect(market.state.requests).toHaveLength(8);
  await new Promise((r) => setTimeout(r, 5));
  const next = await feed.view('1m');
  expect(market.state.requests.slice(8).every((u) => u!.endsWith('limit=3'))).toBe(true);
  expect(next.markets.every((m) => m.candles.length === 120 && new Set(m.candles.map((c) => c[0])).size === 120)).toBe(true);
});

it('says so when prices cannot be reached, waits, and recovers', async () => {
  const feed = new MarketFeed(market.url, 0, 50);
  market.state.broken = true;
  await expect(feed.view('1m')).rejects.toThrow('Live prices cannot be reached');
  await expect(feed.view('1m')).rejects.toThrow('Live prices cannot be reached');
  expect(market.state.requests.length).toBeLessThanOrEqual(8);
  market.state.broken = false;
  await new Promise((r) => setTimeout(r, 60));
  expect((await feed.view('1m')).markets).toHaveLength(8);
});

it('accepts only a safe address', () => {
  expect(() => testConfig({ MARKET_DATA_URL: 'http://evil.example' })).toThrow(/MARKET_DATA_URL/);
});
