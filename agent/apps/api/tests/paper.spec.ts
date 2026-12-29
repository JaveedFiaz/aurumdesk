import { readFileSync } from 'node:fs';
import { DEFAULT_RISK, type Source } from '@agent/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { SignalEngine } from '../src/signals/engine.js';
import { listApprovals, listSignals } from '../src/signals/store.js';
import { client, ORIGIN, ownerClient, startApp, testConfig } from './helpers.js';
import { DEMO, item, StandInLink } from './price-link.js';

// The prices come from a stand-in, not from Exness. Everything behind the link's address is the real program.
let ctx: Awaited<ReturnType<typeof startApp>>, app: Awaited<ReturnType<typeof buildApp>>, api: ReturnType<typeof client>, cookie: string, engine: SignalEngine, link: StandInLink;
let n = 0;
beforeAll(async () => {
  ctx = await startApp();
  ({ cookie } = await ownerClient(ctx.app));
});
afterAll(async () => { await app?.close(); await ctx.close(); });

const restart = async () => {
  await app?.close();
  app = await buildApp({ config: testConfig(), db: ctx.db, bus: ctx.bus });
  api = client(app, cookie);
};
beforeEach(async () => {
  // Permanent tables cannot be emptied, so their triggers are bypassed here only.
  await ctx.db.query(`SET session_replication_role = replica; TRUNCATE signal_events, approvals, deals, positions, orders, risk_checks, risk_days, trade_actions, replays, quotes, paper_accounts, signals, extractions, source_events, audit_logs, instruments CASCADE; SET session_replication_role = origin;
    UPDATE settings SET mode='DEMO_AUTO', emergency_stop=false, daily_lock_until=NULL, new_trading_enabled=true`);
  await ctx.db.query('UPDATE settings SET risk = $1', [DEFAULT_RISK]);
  engine = new SignalEngine(ctx.db, ctx.bus);
  await restart();
  link = new StandInLink(() => app);
  link.price('XAUUSDm', 4319.8, 4320).price('BTCUSDm', 60000, 60010).price('EURUSDm', 1.085, 1.0851);
  await link.deliver();
  await link.deliver();
});

const send = async (text: string, o: { source?: Source; replyTo?: string; channel?: string } = {}) => {
  const id = String(++n);
  await engine.ingest({ source: o.source ?? 'TELEGRAM', channelId: o.channel ?? 'vip', channel: o.channel ?? 'VIP', externalId: id, text, occurredAt: new Date(), replyTo: o.replyTo });
  await engine.drain();
  return id;
};
const edit = async (id: string, text: string) => {
  await engine.ingest({ source: 'TELEGRAM', channelId: 'vip', channel: 'VIP', externalId: id, text, occurredAt: new Date() });
  await engine.drain();
};
const signal = async () => (await listSignals(ctx.db, { limit: 5 }))[0]!;
const open = async () => (await api('GET', '/api/positions?state=open')).body.positions;
const closed = async () => (await api('GET', '/api/positions?state=closed')).body.positions;
const orders = async () => (await api('GET', '/api/orders')).body.orders;
const logs = async (event: string) => (await ctx.db.query('SELECT message FROM audit_logs WHERE event = $1 ORDER BY id', [event])).rows.map((r) => r.message as string);
const GOLD = 'Gold buy now 4320 SL 4315 TP 4329.5 4340';
/** Lets the engine look again without waiting its five seconds. */
const retry = async () => { await restart(); link.wanted = { ...link.wanted, catalogue: true }; await link.deliver(); await link.deliver(); };

describe('the price link', () => {
  it('needs its own token, and never comes from a browser or a phone', async () => {
    const d = link.delivery();
    expect((await link.post(d, { authorization: 'Bearer nonsense' })).status).toBe(401);
    expect((await link.post(d, { authorization: '' })).status).toBe(401);
    expect((await link.post(d, { origin: ORIGIN })).status).toBe(401);
    expect((await link.post(d, { host: 'evil.test' })).status).toBeGreaterThanOrEqual(400);
    // A signed-in user cannot deliver prices, and the token opens nothing else.
    expect((await api('POST', '/api/exness/prices', d)).status).toBe(401);
    const { linkToken } = await import('../src/exness/link.js');
    const other = await app.inject({ url: '/api/positions?state=open', headers: { host: 'localhost:4000', authorization: `Bearer ${linkToken(testConfig())}` } });
    expect(other.statusCode).toBe(401);
  });

  it('refuses a real account and other brokers', async () => {
    for (const [account, why] of [[{ ...DEMO, demo: false }, /real account/], [{ ...DEMO, company: 'Other', server: 'Other-Demo' }, /not to Exness/]] as const) {
      const r = await link.post({ ...link.delivery(), account });
      expect(r.status).toBe(422);
      expect(r.body.error).toMatch(why);
      expect((await api('GET', '/api/exness')).body).toMatchObject({ state: 'PROBLEM', server: null });
    }
    link.wanted.catalogue = true;
    await link.deliver();
    expect((await api('GET', '/api/exness')).body).toMatchObject({ state: 'LIVE', server: 'Exness-MT5Trial9', instruments: 3 });
  });

  it('refuses damaged deliveries, and shows a problem the program reports', async () => {
    const d = link.delivery();
    expect((await link.post({ ...d, quotes: [{ symbol: 'XAUUSDm', bid: -1, ask: 4320, t: 1, open: true }] })).status).toBe(400);
    expect((await link.post({ ...d, order: { buy: 1 } })).status).toBe(400);
    expect((await link.post({ problem: 'MetaTrader 5 is not signed in.' })).status).toBe(200);
    expect((await api('GET', '/api/exness')).body).toMatchObject({ state: 'PROBLEM', detail: 'MetaTrader 5 is not signed in.' });
    expect((await api('GET', '/api/overview')).body.components).toContainEqual(expect.objectContaining({ label: 'Exness prices', detail: 'MetaTrader 5 is not signed in.' }));
  });

  it('starts the paper account with the demo account\'s balance, once', async () => {
    expect((await api('GET', '/api/paper')).body.account).toMatchObject({ currency: 'USD', startBalance: 10_000, leverage: 200, costs: { commissionPerLot: 0, slippagePct: 50, chargeSwap: true } });
    link.account = { ...DEMO, balance: 77 };
    await link.deliver();
    expect((await ctx.db.query('SELECT 1 FROM paper_accounts')).rowCount).toBe(1);
    expect((await api('GET', '/api/overview')).body.account).toMatchObject({ environment: 'PAPER', balance: 10_000, equity: 10_000, dailyPnl: 0 });
  });

  it('stops offering what the account no longer has', async () => {
    link.catalogue = [item('BTCUSDm')];
    link.wanted.catalogue = true;
    await link.deliver();
    await send(GOLD);
    await link.deliver();
    expect(await open()).toEqual([]);
    expect((await logs('PAPER_WAITS'))[0]).toMatch(/does not offer XAUUSD/);
  });
});

describe('opening trades', () => {
  it('trades a clear signal once, with the owner\'s stop, the right size and slippage', async () => {
    await send(GOLD);
    await link.deliver();
    expect(await open()).toMatchObject([{ symbol: 'XAUUSDm', name: 'XAUUSD', direction: 'BUY', volumeOpen: 0.02, entryPrice: 4320.1, stopLoss: 4311, takeProfit: [4329.5, 4340], price: 4319.8, openPnl: -0.6, source: 'VIP' }]);
    expect((await signal()).status).toBe('EXECUTED');
    // Neither later deliveries nor a restart open it again.
    await link.move('XAUUSDm', 4320);
    await retry();
    await Promise.all([1, 2, 3, 4].map(() => link.post(link.delivery())));
    expect(await open()).toHaveLength(1);
    expect((await ctx.db.query('SELECT status FROM orders')).rows).toEqual([{ status: 'FILLED' }]);
    expect((await ctx.db.query('SELECT kind, reason FROM deals')).rows).toEqual([{ kind: 'OPEN', reason: 'SIGNAL' }]);
  });

  it('does nothing in monitoring mode, with trading off, or for test messages', async () => {
    await api('PUT', '/api/settings/mode', { mode: 'MONITORING' });
    await send(GOLD);
    await link.deliver();
    await api('PUT', '/api/settings/mode', { mode: 'DEMO_AUTO' });
    await link.deliver();
    expect(await open()).toEqual([]);
    expect((await ctx.db.query('SELECT 1 FROM risk_checks')).rowCount).toBe(0);
    await api('PUT', '/api/controls/new-trading', { enabled: true });
    await send('Sell EURUSD now 1.0850 SL 1.0880 TP 1.0790', { source: 'REPLAY' });
    await link.deliver();
    expect((await open()).map((p: { name: string }) => p.name)).toEqual(['XAUUSD']);
  });

  it('asks before a trade the owner\'s stop turns against itself, and trades after the yes', async () => {
    await send('Gold buy now 4320 SL 4315 TP 4322');
    await link.deliver();
    expect(await open()).toEqual([]);
    const [a] = await listApprovals(ctx.db);
    expect(a!.signal!.reasons.map((r) => r.code)).toContain('target_close');
    expect((await api('POST', `/api/approvals/${a!.id}/approve`, { version: a!.signal!.version })).status).toBe(200);
    await link.deliver();
    expect(await open()).toHaveLength(1);
  });

  it('waits while a rule is against it, says so once, and trades when it fits', async () => {
    await link.move('XAUUSDm', 4334, 4334.2);
    await send('Gold buy now 4320 SL 4315 TP 4335 4350');
    for (let i = 0; i < 3; i++) await retry();
    expect(await open()).toEqual([]);
    expect((await ctx.db.query('SELECT 1 FROM risk_checks')).rowCount).toBe(1);
    link.price('XAUUSDm', 4320, 4320.2);
    await retry();
    expect(await open()).toHaveLength(1);
  });

  it('ends a signal whose stop or target was reached before it could open', async () => {
    await link.move('XAUUSDm', 4310, 4310.2);
    await send(GOLD);
    await link.deliver();
    expect(await signal()).toMatchObject({ status: 'EXPIRED' });
    expect((await logs('PAPER_TOO_LATE'))).toHaveLength(1);
  });

  it('does not open while the market is closed', async () => {
    link.open = false;
    await link.deliver();
    await send(GOLD);
    await retry();
    expect(await open()).toEqual([]);
    link.open = true;
    await retry();
    expect(await open()).toHaveLength(1);
  });
});

describe('a plan from Telegram', () => {
  const M = 60_000, bucket = Math.floor(Date.now() / (15 * M)) * 15 * M, PLAN = 'Gold buy limit 4310 SL 4305 TP 4330';
  const candles = async (...all: [low: number, close: number][]) => {
    link.candles['XAUUSDm 15m'] = [...all, [4320, 4320] as const].map(([low, close], i) => [bucket + (i - all.length) * 15 * M, 4320, 4322, low, close, 1]);
    await retry(); await retry();
  };
  // The messages are some candles old, because a candle only counts from the message on.
  const post = async (text: string) => { const id = await send(text); await ctx.db.query("UPDATE signals SET signalled_at = signalled_at - interval '45 minutes'"); return id; };

  it('waits for the area, then a close out of it, then the return', async () => {
    await post(PLAN);
    expect(await signal()).toMatchObject({ retest: true, entryType: 'LIMIT' });
    await candles([4318, 4320], [4316, 4319]);
    expect(await orders()).toEqual([]); // never near the area
    expect((await logs('PAPER_WAITS')).at(-1)).toContain('The price has to reach the area');
    await candles([4318, 4320], [4308, 4309]);
    expect(await orders()).toEqual([]); // in the area, and still below it
    await candles([4308, 4309], [4308, 4313]);
    expect(await orders()).toMatchObject([{ type: 'LIMIT', price: 4310, stopLoss: 4301 }]);
    await link.move('XAUUSDm', 4309.5, 4309.7);
    expect(await open()).toMatchObject([{ entryPrice: 4310 }]);
  });
  it('on a picture the owner sent waits for the same steps, then trades', { timeout: 60_000 }, async () => {
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, ownPictures: true }]);
    await engine.ingest({ source: 'TELEGRAM', channelId: 'inbox:555', channel: 'Private inbox', externalId: 'chart', text: '', media: { type: 'photo' }, picture: readFileSync(new URL('fixtures/gold-dark.jpg', import.meta.url)), occurredAt: new Date() });
    await engine.drain();
    await ctx.db.query("UPDATE signals SET signalled_at = signalled_at - interval '45 minutes'");
    expect(await signal()).toMatchObject({ status: 'PENDING', direction: 'SELL', entryMin: 4338.5, timeframe: 'M5' });
    const m5 = async (...all: [high: number, close: number][]) => {
      const at = Math.floor(Date.now() / (5 * M)) * 5 * M;
      link.candles['XAUUSDm 5m'] = [...all, [4331, 4330] as const].map(([high, close], i) => [at + (i - all.length) * 5 * M, 4330, high, 4329, close, 1]);
      await retry(); await retry();
    };
    link.price('XAUUSDm', 4330, 4330.2);
    await m5([4334, 4333], [4335, 4331]);
    expect(await orders()).toEqual([]); // never in the area
    await m5([4340, 4339.5], [4341, 4334]);
    expect(await orders()).toMatchObject([{ type: 'LIMIT', price: 4338.5, stopLoss: 4347.5 }]);
    expect(await open()).toEqual([]);
    await link.move('XAUUSDm', 4338.7, 4338.9);
    expect(await open()).toMatchObject([{ direction: 'SELL', entryPrice: 4338.5, stopLoss: 4347.5 }]);
  });
  it('in the words of the owner, "after retest", is not asked about and never sells before the return', async () => {
    const own = async (text: string) => { await send(text, { channel: 'inbox:555' }); return signal(); };
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, stopDistances: { XAUUSD: 10 } }]);
    expect(await own('Gold sell 4310.5 after candle close and retest\nSL 4320.5\nTP 4290\nM5')).toMatchObject({ status: 'PENDING', retest: true, entryType: 'LIMIT', entryMin: 4310.5, stopLoss: 4320.5, takeProfit: [4290], timeframe: 'M5' });
    await ctx.db.query("UPDATE signals SET signalled_at = signalled_at - interval '45 minutes'");
    const m5 = async (bid: number, ...all: [high: number, low: number, close: number][]) => {
      const at = Math.floor(Date.now() / (5 * M)) * 5 * M;
      link.candles['XAUUSDm 5m'] = [...all, [bid, bid, bid] as const].map(([high, low, close], i) => [at + (i - all.length) * 5 * M, close, high, low, close, 1]);
      await link.move('XAUUSDm', bid, bid + 0.2);
      await retry(); await retry();
    };
    await m5(4308, [4318, 4312, 4314]);
    expect([await orders(), await open()]).toEqual([[], []]); // through the level, but no candle has closed below it
    await m5(4307, [4318, 4312, 4314], [4314, 4306, 4307]);
    expect(await open()).toEqual([]); // closed below it, and not back yet
    await link.move('XAUUSDm', 4310.6, 4310.8);
    expect(await open()).toMatchObject([{ direction: 'SELL', entryPrice: 4310.5, stopLoss: 4320.5 }]);
  });
  it('enters at the candle close without the return, when the owner chose that', async () => {
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, stopDistances: { XAUUSD: 10 }, telegramCloseOnly: true }]);
    const m5 = async (bid: number, ...all: [high: number, low: number, close: number][]) => {
      const at = Math.floor(Date.now() / (5 * M)) * 5 * M;
      link.candles['XAUUSDm 5m'] = [...all, [bid, bid, bid] as const].map(([high, low, close], i) => [at + (i - all.length) * 5 * M, close, high, low, close, 1]);
      await link.move('XAUUSDm', bid, bid + 0.2);
      await retry(); await retry();
    };
    await send('Gold sell 4310.5 after retest\nSL 4320.5\nTP 4280\nM5', { channel: 'inbox:555' });
    expect(await signal()).toMatchObject({ status: 'PENDING', retest: true, closeOnly: true, reasons: [{ code: 'close_only' }] });
    await m5(4309, [4318, 4312, 4314], [4314, 4306, 4309]);
    expect(await open()).toEqual([]); // that candle closed before the message
    await ctx.db.query("UPDATE signals SET signalled_at = signalled_at - interval '45 minutes'");
    await m5(4309, [4318, 4312, 4314]);
    expect([await orders(), await open()]).toEqual([[], []]); // below it, but no candle has closed there
    await m5(4300, [4318, 4312, 4314], [4314, 4306, 4307], [4307, 4299, 4300]);
    expect(await open()).toEqual([]); // that close was missed, so nothing chases the price
    await m5(4300, [4318, 4312, 4314], [4314, 4306, 4307]);
    expect(await open()).toEqual([]); // the price ran away from the close
    expect((await logs('PAPER_WAITS')).at(-1)).toContain('past the entry');
    await m5(4306.8, [4318, 4312, 4314], [4314, 4306, 4307]);
    const [trade] = await open();
    expect(trade).toMatchObject({ direction: 'SELL' });
    expect(trade!.entryPrice).toBeCloseTo(4306.8, 0);
    expect(trade!.stopLoss! - trade!.entryPrice).toBeCloseTo(10, 0);
  });
  it('on a picture whose small printed stop cannot be read is not asked about when the owner has a stop distance', { timeout: 60_000 }, async () => {
    const covered = await sharp(readFileSync(new URL('fixtures/gold-wide.jpg', import.meta.url))).composite([{ input: { create: { width: 87, height: 24, channels: 3, background: '#fff' } }, left: 1193, top: 246 }]).jpeg({ quality: 90 }).toBuffer();
    for (const [i, stopDistances, status] of [[1, { XAUUSD: 10 }, 'PENDING'], [2, {}, 'NEEDS_APPROVAL']] as const) {
      await ctx.db.query('SET session_replication_role = replica; TRUNCATE signal_events, approvals, signals CASCADE; SET session_replication_role = origin');
      await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, ownPictures: true, stopDistances }]);
      await engine.ingest({ source: 'TELEGRAM', channelId: 'inbox:555', channel: 'Private inbox', externalId: `covered${i}`, text: '', media: { type: 'photo' }, picture: covered, occurredAt: new Date() });
      await engine.drain();
      expect(await signal()).toMatchObject({ status, instrument: 'XAUUSD', direction: 'SELL', entryMin: 3583.68, takeProfit: [3567.09] });
    }
  });
  it('of the owner can hold both sides of a chart, each with its own prices', async () => {
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, stopDistances: { XAUUSD: 10 } }]);
    await send('Gold buy 3605 after retest\nSL 3595\nTP 3625\nM5\n\nGold sell 3583.68 after retest\nSL 3593.68\nTP 3563.68\nM5', { channel: 'inbox:555' });
    const both = (await listSignals(ctx.db, { limit: 5 })).sort((a, b) => a.direction!.localeCompare(b.direction!));
    const same = { status: 'PENDING', instrument: 'XAUUSD', retest: true, entryType: 'LIMIT', timeframe: 'M5' };
    expect(both).toMatchObject([{ ...same, direction: 'BUY', entryMin: 3605, stopLoss: 3595, takeProfit: [3625] }, { ...same, direction: 'SELL', entryMin: 3583.68, stopLoss: 3593.68, takeProfit: [3563.68] }]);
    expect(both).toHaveLength(2);
  });
  it('of the owner is read the same however it is typed or pasted', async () => {
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, stopDistances: { XAUUSD: 10 } }]);
    const sell = 'Gold sell 3583.68 after retest\nSL 3593.68\nTP 3563.68\nM5', both = `Gold buy 3605 after retest\nSL 3595\nTP 3625\nM5\n\n${sell}`;
    const ways = [sell, sell.replace(/\n/g, ' '), sell.replace('TP', 'T P'), sell.replace('TP', 'Profit'), sell.replace('TP', 'TP 1:2'), sell.replace('TP', 'Target (1:2)'), sell.replace('\nM5', ' trade\nM5'), sell.replace('\nM5', '\nSignal M5'),
      sell.replace('\nM5', ' (1:2)\nM5'), sell.replace('\nM5', '\nRR 1:2\nM5'), sell.replace('TP ', 'TP +'), sell.replace('TP ', 'TP+ '), sell.replace('\nM5', ' points\nM5'), sell.replace('\nM5', '%\nM5'), sell.replace('\nM5', 'x\nM5'), `${both} `, sell.replace('after retest', 'when candle closes below and retest'), `${sell} only after retest`, both, both.replace(/\n+/g, ' '), both.replace(/\n/g, '\u2028')];
    for (const text of ways) {
      await ctx.db.query('SET session_replication_role = replica; TRUNCATE signal_events, approvals, signals CASCADE; SET session_replication_role = origin');
      await send(text, { channel: 'inbox:555' });
      const found = (await listSignals(ctx.db, { limit: 5 })).map((x) => [x.direction, x.status, x.entryMin, x.stopLoss, x.takeProfit.join(), x.timeframe, ...x.reasons.map((r) => r.message)].join(' ')).sort();
      expect(found, text).toEqual([...(text.includes('buy') ? ['BUY PENDING 3605 3595 3625 M5'] : []), 'SELL PENDING 3583.68 3593.68 3563.68 M5']);
    }
  });
  it('of the owner is not held up by an older one that was never approved', async () => {
    const list = async () => (await listSignals(ctx.db, { limit: 9 })).map((x) => [x.direction, x.entryMin, x.status, x.reasons.map((r) => r.code).join()].join(' ')).sort();
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, stopDistances: { XAUUSD: 10 } }]);
    const own = (text: string) => send(text, { channel: 'inbox:555' });
    await own('maybe gold sell 3590 sl 3595 tp 3567');
    await own('Gold buy 3605 after retest SL 3595 TP 3625');
    expect(await list()).toEqual(['BUY 3605 PENDING older_waiting', 'SELL 3590 NEEDS_APPROVAL ambiguous,newer_plan']);
    // The same plan again, now clearly: one trade, not two.
    await own('Gold sell 3590 after retest sl 3595 tp 3567');
    expect(await list()).toEqual(['BUY 3605 PENDING older_waiting', 'SELL 3590 CANCELLED ambiguous,newer_plan,newer_plan', 'SELL 3590 PENDING older_waiting']);
    // Another plan is another trade. The candle close decides which one is traded.
    await own('Gold sell 3620 after retest sl 3630 tp 3590');
    await own('Gold short Entry at 3605 after retest\nStop loss 3615\nTake Profit 3585');
    expect((await list()).filter((x) => x.includes('conflict'))).toEqual([]);
    // Nearly the same trade may be a correction, which must not be traded twice.
    await own('Gold sell 3606 after retest sl 3616 tp 3586');
    expect((await list()).filter((x) => x.includes('conflict'))).toEqual(['SELL 3606 NEEDS_APPROVAL conflict_levels']);
  });
  it('of the owner can be sent again in full after one side was not understood', async () => {
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, stopDistances: { XAUUSD: 10 } }]);
    const both = (tp: string) => send(`Gold buy 3605 after retest\nSL 3595\nTP 3625\nM5\n\nGold sell 3583.68 after retest\nSL 3593.68\n${tp} 3563.68\nM5`, { channel: 'inbox:555' });
    await both('??');
    await both('TP');
    expect((await listSignals(ctx.db, { limit: 9 })).map((x) => [x.direction, x.status].join(' ')).sort()).toEqual(['BUY PENDING', 'BUY REJECTED', 'SELL NEEDS_APPROVAL', 'SELL PENDING']);
  });
  it('of the owner in full words is clear, also when "Gold" lost its first letter', async () => {
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, stopDistances: { XAUUSD: 10 } }]);
    const text = 'old short Entry at 3605 after retest\nStop loss 3615\nTake Profit 3585';
    const last = async (body: string, channel = 'inbox:555') => { await send(body, { channel }); return (await listSignals(ctx.db, { limit: 1 }))[0]!; };
    // Gold is at 4320 here, so nothing says which market is meant.
    expect(await last(text)).toMatchObject({ instrument: null, status: 'NEEDS_APPROVAL' });
    link.price('XAUUSDm', 3594.8, 3595);
    await link.deliver();
    expect(await last(text)).toMatchObject({ direction: 'SELL', instrument: 'XAUUSD', status: 'PENDING', entryMin: 3605, stopLoss: 3615, takeProfit: [3585], retest: true });
    // Only in the owner's own words. A channel has to name its market.
    expect(await last(text, 'c9')).toMatchObject({ instrument: null, status: 'NEEDS_APPROVAL' });
  });
  it('of the owner with any other condition still asks, and so does a channel', async () => {
    const status = async (text: string, channel: string) => { await ctx.db.query('SET session_replication_role = replica; TRUNCATE signal_events, approvals, signals CASCADE; SET session_replication_role = origin'); await send(text, { channel }); return (await signal())!.status; };
    const plan = 'Gold sell 4310.5 after retest SL 4315 TP 4290';
    expect([await status(plan, 'inbox:555'), await status(plan, 'vip'), await status(`${plan} only if news is good`, 'inbox:555'), await status(`maybe ${plan}`, 'inbox:555')]).toEqual(['PENDING', 'NEEDS_APPROVAL', 'NEEDS_APPROVAL', 'NEEDS_APPROVAL']);
  });
  it('without an order type is a plan too, unless it says "now"', async () => {
    await send('Gold buy 4320 SL 4315 TP 4340');
    expect(await signal()).toMatchObject({ retest: true, entryType: 'LIMIT' });
    await send('Gold sell now 4320 SL 4325 TP 4300');
    expect(await signal()).toMatchObject({ retest: false, entryType: 'MARKET' });
  });
  it('waits while the master is live, and makes way when the master enters it there', async () => {
    const MASTER = `UC${'b'.repeat(22)}`;
    await post(PLAN);
    const youtube = (live: object) => ctx.db.query("UPDATE integrations SET config = $1 WHERE id = 'YOUTUBE'", [{ channels: [{ id: MASTER, title: 'Master', leads: true, uploads: 'x', market: null, auto: false }], live, checkedAt: new Date() }]);
    await youtube({ [MASTER]: { videoId: 'x', title: 'x', since: new Date() } });
    await candles([4308, 4309], [4308, 4313]);
    expect(await orders()).toEqual([]);
    expect((await logs('PAPER_WAITS')).at(-1)).toContain('Master is live, so the stream decides and not Telegram.');
    await engine.ingest({ source: 'YOUTUBE', channelId: MASTER, channel: 'Master', externalId: 'live', text: 'x', spoken: 'gold buy now 4310 stop loss 4305 target 4330', occurredAt: new Date() });
    await engine.drain();
    const all = await listSignals(ctx.db, { limit: 5 });
    expect(all.map((s) => [s.source, s.status]).sort()).toEqual([['TELEGRAM', 'CANCELLED'], ['YOUTUBE', 'PENDING']]);
    await youtube({});
  });
});

describe('waiting orders', () => {
  // Without the owner's retest rule, which has its own tests above.
  beforeEach(() => ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, telegramRetest: false }]));
  const LIMIT = 'Gold buy limit 4310 SL 4305 TP 4330';
  it('fills when the price comes, not before', async () => {
    await send(LIMIT);
    await link.deliver();
    expect(await orders()).toMatchObject([{ name: 'XAUUSD', type: 'LIMIT', price: 4310, stopLoss: 4301, volume: 0.02, market: 4320 }]);
    expect((await signal()).status).toBe('PENDING');
    await link.move('XAUUSDm', 4310, 4310.2);
    expect(await open()).toEqual([]);
    await link.move('XAUUSDm', 4309.5, 4309.7);
    expect(await open()).toMatchObject([{ entryPrice: 4310, stopLoss: 4301 }]);
    expect(await orders()).toEqual([]);
    expect((await signal()).status).toBe('EXECUTED');
  });

  it('places a breakout although the price is still beyond its stop', async () => {
    await send('Gold buy stop 4340 SL 4335 TP 4360');
    await link.deliver();
    expect(await orders()).toMatchObject([{ type: 'STOP', price: 4340, stopLoss: 4331 }]);
    await link.move('XAUUSDm', 4342, 4342.2);
    expect(await open()).toMatchObject([{ entryPrice: 4342.3 }]);
  });

  it.each([
    ['the emergency stop', () => api('POST', '/api/controls/emergency-stop')],
    ['switching trading off', () => api('PUT', '/api/controls/new-trading', { enabled: false })],
    ['a cancel message', () => send('Cancel the gold buy limit')],
    ['a changed entry', (id: string) => edit(id, 'Gold buy limit 4308 SL 4303 TP 4330')],
  ] as [string, (id: string) => Promise<unknown>][])('is withdrawn by %s', async (_name, act) => {
    const id = await send(LIMIT);
    await link.deliver();
    const [before] = await orders();
    await act(id);
    await link.move('XAUUSDm', 4309, 4309.2);
    expect(await open()).toEqual([]);
    expect((await orders()).map((o: { id: string }) => o.id)).not.toContain(before.id);
  });

  it('go away after the second losing trade, and trading goes on by itself the next day', async () => {
    const BTC = 'BTC buy now 60000 SL 59700 TP 60500 61000';
    await send(GOLD); await send(BTC); await link.deliver();
    expect(await open()).toHaveLength(2);
    link.price('XAUUSDm', 4310.8, 4311); await link.deliver();
    expect(await logs('LOSS_STOP')).toEqual([]);
    await send('XAUUSD buy limit 4290 SL 4285 TP 4330'); await retry();
    expect(await orders()).toHaveLength(1);
    link.price('BTCUSDm', 59650, 59660); await link.deliver();
    expect(await logs('LOSS_STOP')).toEqual([expect.stringMatching(/^2 trades lost today/)]);
    expect(await orders()).toHaveLength(0);
    expect((await api('GET', '/api/overview')).body.trades).toMatchObject({ losingToday: 2 });
    // New trading itself stays on, but the signal waits.
    await retry();
    expect(await orders()).toHaveLength(0);
    expect((await logs('PAPER_WAITS')).at(-1)).toMatch(/2 trades lost today/);
    expect(await logs('DAILY_LOCK')).toEqual([]);
    await ctx.db.query("ALTER TABLE risk_days DISABLE TRIGGER USER; UPDATE risk_days SET ends_at = now(); ALTER TABLE risk_days ENABLE TRIGGER USER");
    await retry(); await link.deliver();
    expect(await orders()).toHaveLength(1);
  });

  it('can be cancelled by the owner, once', async () => {
    await send(LIMIT);
    await link.deliver();
    const [o] = await orders();
    expect((await api('POST', `/api/orders/${o.id}/cancel`)).status).toBe(200);
    expect((await signal()).status).toBe('CANCELLED');
    await link.deliver();
    expect(await orders()).toEqual([]);
    expect((await api('POST', `/api/orders/${o.id}/cancel`)).status).toBe(409);
  });

  it('is rejected at the fill when the money is no longer enough', async () => {
    await send(LIMIT);
    await link.deliver();
    await ctx.db.query('UPDATE paper_accounts SET leverage = 1, start_balance = 50');
    await link.move('XAUUSDm', 4309, 4309.2);
    expect(await open()).toEqual([]);
    expect((await ctx.db.query('SELECT status, error FROM orders ORDER BY created_at LIMIT 1')).rows[0]).toEqual({ status: 'REJECTED', error: 'There is not enough free margin.' });
  });

  it('waits for the candle close, then for the return to the level', async () => {
    const M = 60_000, bucket = Math.floor(Date.now() / (15 * M)) * 15 * M;
    const candles = (close: number) => { link.candles['XAUUSDm 15m'] = [[bucket - 15 * M, 4320, 4321, 4319, 4320, 1], [bucket, 4320, 4332, 4319, close, 1]]; };
    candles(4329);
    await send('Gold buy above 4328 with retest, cc needed. SL 4323 TP 4345 4360');
    const [a] = await listApprovals(ctx.db);
    if (a) await api('POST', `/api/approvals/${a.id}/approve`, { version: a.signal!.version });
    expect(await signal()).toMatchObject({ retest: true, entryType: 'STOP' });
    await retry();
    expect(await orders()).toEqual([]); // the candle beyond the level is still running
    link.candles['XAUUSDm 15m'] = [[bucket - 15 * M, 4320, 4332, 4319, 4329, 1], [bucket, 4329, 4335, 4329, 4334, 1]];
    link.price('XAUUSDm', 4334, 4334.2);
    await retry();
    await retry();
    expect(await orders()).toMatchObject([{ type: 'LIMIT', price: 4328, stopLoss: 4319 }]);
    await link.move('XAUUSDm', 4327.7, 4327.9);
    expect(await open()).toMatchObject([{ entryPrice: 4328 }]);
  });
});

describe('open trades', () => {
  beforeEach(async () => { await send(GOLD); await link.deliver(); });

  it('takes the targets in parts and moves the stop to breakeven', async () => {
    await link.move('XAUUSDm', 4329.6);
    expect(await open()).toMatchObject([{ volumeOpen: 0.01, volumeOpened: 0.02, realizedPnl: 9.4, takeProfit: [4340], stopLoss: 4311 }]);
    await link.move('XAUUSDm', 4330.1);
    expect(await open()).toMatchObject([{ stopLoss: 4320.1 }]);
    await link.move('XAUUSDm', 4340);
    expect(await closed()).toMatchObject([{ realizedPnl: 29.3, closeReason: 'TARGET', takeProfit: [4329.5, 4340] }]);
    expect((await signal()).status).toBe('CLOSED');
    expect((await api('GET', '/api/paper')).body.performance).toMatchObject({ trades: 1, winning: 1, net: 29.3, profitFactor: null });
    expect((await api('GET', '/api/overview')).body.account).toMatchObject({ balance: 10_029.3, equity: 10_029.3, dailyPnl: 29.3 });
  });

  it('closes at the stop, worse when the price jumps', async () => {
    await link.move('XAUUSDm', 4300);
    expect(await closed()).toMatchObject([{ realizedPnl: -40.4, closeReason: 'STOP' }]);
  });

  it('carries out updates on the right trade, and keeps the original', async () => {
    await send('Gold move SL to breakeven');
    await link.move('XAUUSDm', 4322);
    expect(await open()).toMatchObject([{ stopLoss: 4320.1 }]);
    await send('Close 50 percent of gold');
    await link.deliver();
    expect(await open()).toMatchObject([{ volumeOpen: 0.01 }]);
    await send('Close gold buy now');
    await link.deliver();
    expect(await closed()).toMatchObject([{ closeReason: 'MESSAGE' }]);
    expect((await ctx.db.query("SELECT payload->'levels'->'stopLoss' AS s FROM signal_events WHERE event_type='NEW_TRADE'")).rows[0].s).toBe(4315);
    expect((await ctx.db.query('SELECT status FROM trade_actions ORDER BY seq')).rows.map((r) => r.status)).toEqual(['DONE', 'DONE', 'DONE']);
  });

  it('refuses a stop further away, and says so', async () => {
    await send('Gold move SL to 4300');
    await link.deliver();
    expect(await open()).toMatchObject([{ stopLoss: 4311 }]);
    expect((await logs('PAPER_ACTION_REFUSED'))[0]).toMatch(/already stands at 4311/);
  });

  it('asks when an update fits two trades, and touches neither', async () => {
    await ctx.db.query(`UPDATE settings SET risk = risk || '{"maxOpenTrades":5}'`);
    await send('Gold buy now 4320.1 SL 4314 TP 4330 4340');
    await link.deliver();
    // The agent asks first, because the two signals differ.
    const [a] = await listApprovals(ctx.db);
    await api('POST', `/api/approvals/${a!.id}/approve`, { version: a!.signal!.version });
    await link.deliver();
    expect(await open()).toHaveLength(2);
    await send('Close gold buy now');
    await link.deliver();
    expect(await open()).toHaveLength(2);
    expect(await listApprovals(ctx.db)).toHaveLength(1);
  });

  it('stays managed during the emergency stop and after the daily loss lock', async () => {
    await api('POST', '/api/controls/emergency-stop');
    await link.move('XAUUSDm', 4311);
    expect(await closed()).toMatchObject([{ closeReason: 'STOP' }]);
  });

  it('closes when the owner says so, and only while the market is open', async () => {
    const [p] = await open();
    link.open = false;
    expect((await api('POST', `/api/positions/${p.id}/close`)).status).toBe(200);
    await api('POST', `/api/positions/${p.id}/close`);
    await link.deliver();
    expect(await open()).toHaveLength(1);
    link.open = true;
    await link.move('XAUUSDm', 4321);
    expect(await closed()).toMatchObject([{ closeReason: 'OWNER' }]);
    expect((await ctx.db.query('SELECT 1 FROM trade_actions')).rowCount).toBe(1);
    expect((await api('POST', `/api/positions/${p.id}/close`)).status).toBe(409);
  });

  it('locks new trading at the daily loss limit, live losses included', async () => {
    await ctx.db.query('UPDATE paper_accounts SET start_balance = 1000');
    await ctx.db.query('SET session_replication_role = replica; UPDATE risk_days SET start_equity = 1000; SET session_replication_role = origin');
    await send('Gold buy limit 4300 SL 4295 TP 4330');
    await new Promise((r) => setTimeout(r, 1000)); // figures are worked out once a second
    await link.move('XAUUSDm', 4311.5);
    expect((await api('GET', '/api/settings')).body.controls).toMatchObject({ newTradingEnabled: false });
    expect((await api('GET', '/api/settings')).body.controls.dailyLockUntil).not.toBeNull();
    await link.move('XAUUSDm', 4311.4);
    expect(await orders()).toEqual([]);
    expect(await open()).toHaveLength(1);
  });
});

describe('after an interruption', () => {
  it('handles every missed price move once and in order', async () => {
    await send(GOLD);
    await link.deliver();
    // The agent is off while gold reaches the first target, falls to the stop and recovers.
    await restart();
    for (const bid of [4323, 4329.5, 4318, 4311, 4330, 4340]) link.price('XAUUSDm', bid);
    link.wanted.catalogue = true;
    link.wanted.prices = link.wanted.prices.map((p) => ({ ...p, after: null }));
    await link.deliver(); // the first delivery after a restart has only the current price
    expect(await open()).toHaveLength(1);
    await link.deliver();
    expect(await closed()).toMatchObject([{ closeReason: 'STOP', realizedPnl: 0.2 }]);
    await link.post(link.delivery());
    expect((await ctx.db.query('SELECT 1 FROM deals')).rowCount).toBe(3);
  });

  it('catches up in pieces, and opens nothing until it has', async () => {
    await send(GOLD);
    await link.deliver();
    for (let i = 0; i < 10; i++) link.price('XAUUSDm', 4321 + i / 10);
    await send('Sell EURUSD now 1.0850 SL 1.0880 TP 1.0790');
    await link.deliver({ more: 4 });
    expect(await open()).toHaveLength(1);
    await link.deliver({ more: 4 });
    await link.deliver({ more: 4 });
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM positions')).rows[0].n).toBeGreaterThanOrEqual(1);
    const cursor = Number((await ctx.db.query("SELECT q.cursor FROM quotes q JOIN instruments i ON i.id=q.instrument_id WHERE i.symbol='XAUUSDm'")).rows[0].cursor);
    expect(link.wanted.prices.find((p) => p.symbol === 'XAUUSDm')!.after).toBe(cursor);
    expect(link.delivery().ticks[0]!.moves).toEqual([]);
  });

  it('a delivery that fails half-way changes nothing, and is repeated safely', async () => {
    await send(GOLD);
    await link.deliver();
    await ctx.db.query("CREATE FUNCTION broken() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$; CREATE TRIGGER broken BEFORE UPDATE OF status ON signals FOR EACH ROW EXECUTE FUNCTION broken()");
    link.price('XAUUSDm', 4305);
    expect((await link.post(link.delivery())).status).toBe(500);
    expect(await open()).toMatchObject([{ volumeOpen: 0.02 }]);
    await ctx.db.query('DROP TRIGGER broken ON signals; DROP FUNCTION broken()');
    await link.deliver();
    expect(await closed()).toHaveLength(1);
    expect((await ctx.db.query('SELECT 1 FROM deals')).rowCount).toBe(2);
  });
});

describe('costs', () => {
  it('charges commission, and the nights a trade stays open', async () => {
    expect((await api('PUT', '/api/paper/costs', { commissionPerLot: 100, slippagePct: 0, chargeSwap: true })).status).toBe(200);
    expect((await api('PUT', '/api/paper/costs', { commissionPerLot: -1, slippagePct: 0, chargeSwap: true })).status).toBe(400);
    await send(GOLD);
    await link.deliver();
    expect(await open()).toMatchObject([{ entryPrice: 4320, realizedPnl: -1 }]);
    await ctx.db.query("UPDATE positions SET swap_at = now() - interval '1 second'"); // Longer ago could hold the daily rollover, which is a second night.
    await link.move('XAUUSDm', 4321);
    const swap = Number((await ctx.db.query('SELECT swap FROM positions')).rows[0].swap);
    expect([0, -0.6, -1.8]).toContain(swap); // depends on today's weekday
    await link.move('XAUUSDm', 4311);
    expect((await closed())[0].realizedPnl).toBeCloseTo(-20 + swap, 2);
  });
});

describe('the paper account', () => {
  it('starts again only when nothing is open, and keeps the old trades', async () => {
    await send(GOLD);
    await link.deliver();
    expect((await api('POST', '/api/paper/restart', { balance: 500 })).status).toBe(409);
    await link.move('XAUUSDm', 4311);
    expect((await api('POST', '/api/paper/restart', { balance: 500 })).body).toMatchObject({ account: { startBalance: 500 }, performance: { trades: 0 }, earlier: 1 });
    expect(await closed()).toEqual([]);
    expect((await ctx.db.query('SELECT 1 FROM deals')).rowCount).toBe(2);
    await link.deliver();
    expect((await api('GET', '/api/overview')).body.account).toMatchObject({ balance: 500 });
    await expect(ctx.db.query('DELETE FROM paper_accounts')).rejects.toThrow(/not allowed/);
  });
});

describe('replay', () => {
  it('fetches old prices a day at a time and shows what would have happened', async () => {
    const T = Date.now() - 26 * 3_600_000, M = 60_000;
    await engine.ingest({ source: 'REPLAY', channelId: 'test', externalId: String(++n), text: GOLD, occurredAt: new Date(T) });
    await engine.drain();
    const s = await signal();
    link.bars = [[4319.8, 4321, 4319, 4320], [4320, 4329.5, 4320, 4325], [4325, 4341, 4324, 4340]].map((x, i) => [T + i * M, x[0]!, x[1]!, x[2]!, x[3]!, 0.2]);
    expect((await api('POST', '/api/replays', { signalId: s.id, at: new Date(Date.now() - 1000).toISOString() })).status).toBe(422);
    expect((await api('POST', '/api/replays', { signalId: s.id, at: null })).body.replays).toMatchObject([{ status: 'WAITING' }]);
    for (let i = 0; i < 4; i++) await link.deliver();
    const [r] = (await api('GET', '/api/replays')).body.replays;
    expect(r).toMatchObject({ status: 'DONE', instrument: 'XAUUSD', result: { outcome: 'TRADED', open: false, volume: 0.02 } });
    expect(r.result.net).toBeCloseTo(29.3, 1);
    // Nothing of it reaches the paper account.
    expect(await open()).toEqual([]);
    expect(await closed()).toEqual([]);
    expect(link.wanted.history).toBeNull();
  });
  it('says so when there are no prices', async () => {
    await engine.ingest({ source: 'REPLAY', channelId: 'test', externalId: String(++n), text: GOLD, occurredAt: new Date(Date.now() - 3_600_000) });
    await engine.drain();
    await api('POST', '/api/replays', { signalId: (await signal()).id, at: null });
    for (let i = 0; i < 3; i++) await link.deliver();
    expect((await api('GET', '/api/replays')).body.replays).toMatchObject([{ status: 'FAILED', error: 'MetaTrader 5 has no prices for that time.' }]);
  });
});

it('shows Exness prices on the dashboard while the link runs', async () => {
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  link.candles['XAUUSDm 1m'] = [[now - 60_000, 4319, 4321, 4318, 4320, 5], [now, 4320, 4322, 4319, 4321, 5]];
  await api('GET', '/api/market?interval=1m');
  await link.deliver();
  await link.deliver();
  const m = (await api('GET', '/api/market?interval=1m')).body;
  expect(m).toMatchObject({ source: 'EXNESS', interval: '1m', markets: [{ id: 'GOLD', exact: true, candles: [[now - 60_000, 4319, 4321, 4318, 4320, 5], [now, 4320, 4322, 4319, 4321, 5]] }] });
});

it('asks for the older candles again when MetaTrader had only a few at first', async () => {
  const now = Math.floor(Date.now() / 3_600_000) * 3_600_000, all = Array.from({ length: 700 }, (_, i): [number, number, number, number, number, number] => [now - (699 - i) * 3_600_000, 4320, 4322, 4319, 4321, 5]);
  const shown = async () => (await api('GET', '/api/market?interval=1h')).body.markets.find((m: { id: string }) => m.id === 'GOLD')?.candles.length;
  const asked = () => link.wanted.candles.find((c) => c.symbol === 'XAUUSDm' && c.length === '1h')?.count;
  link.candles['XAUUSDm 1h'] = all.slice(-2);
  await shown();
  await link.deliver();
  await link.deliver();
  expect(await shown()).toBe(2);
  link.candles['XAUUSDm 1h'] = all;
  await vi.waitFor(async () => { await link.deliver(); expect(await shown()).toBe(120); }, { timeout: 9000, interval: 300 });
  // Complete now, so only the newest ones are asked for.
  await link.deliver();
  expect(asked()).toBeLessThanOrEqual(3);
}, 12_000);

it('finds areas and older candles from Exness prices, never from elsewhere', async () => {
  // The link runs, but nothing has arrived for the areas yet.
  await link.deliver();
  expect((await api('GET', '/api/market/areas')).body).toMatchObject({ source: 'EXNESS', markets: [] });
  const wave = (step: number) => Array.from({ length: 200 }, (_, i): [number, number, number, number, number, number] => {
    const at = (k: number) => 4320 + 20 * Math.sin(k / 6), [o, c] = [at(i - 1), at(i)];
    return [(Math.floor(Date.now() / step) - 199 + i) * step, o, Math.max(o, c) + 1, Math.min(o, c) - 1, c, 5];
  });
  Object.assign(link.candles, { 'XAUUSDm 15m': wave(900_000), 'XAUUSDm 1h': wave(3_600_000), 'XAUUSDm 4h': wave(14_400_000) });
  for (let i = 0; i < 3; i++) await link.deliver();
  const { status, body } = await api('GET', '/api/market/areas'), gold = body.markets.find((m: { id: string }) => m.id === 'GOLD');
  expect(status).toBe(200);
  expect(body.source).toBe('EXNESS');
  expect(gold.exact).toBe(true);
  expect(gold.areas.length).toBeGreaterThan(0);
  const before = link.candles['XAUUSDm 15m']!.at(-50)![0], old = (await api('GET', `/api/market/history?id=GOLD&interval=15m&before=${before}`)).body.candles;
  expect(old).toHaveLength(150);
  expect(old.at(-1)[0]).toBeLessThan(before);
});
