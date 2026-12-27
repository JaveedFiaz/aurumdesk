import { breakevenStop, DEFAULT_RISK, riskConfigSchema, sizePosition, stopPlan, USUAL_CONTRACTS, type SignalLevels } from '@agent/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { transaction } from '../src/db/index.js';
import { nextReset, RiskEngine } from '../src/risk/engine.js';
import { checkTrade, type GateInput } from '../src/risk/gate.js';
import { getSettings, SettingsService } from '../src/settings.js';
import { SignalEngine } from '../src/signals/engine.js';
import { listApprovals, listSignals } from '../src/signals/store.js';
import { ownerClient, startApp } from './helpers.js';

const gold: SignalLevels = { instrument: 'XAUUSD', direction: 'BUY', entryType: 'MARKET', entryMin: 4320, entryMax: 4320, stopLoss: 4315, takeProfit: [4335] };
const NOW = new Date('2026-12-28T10:00:00Z');
const spec = { tickSize: 0.01, tickValue: 1, minLot: 0.01, maxLot: 50, lotStep: 0.01 };
type Over = { [K in keyof GateInput]?: Partial<GateInput[K]> | null };
function input(o: Over = {}): GateInput {
  const base = {
    signal: { ...gold, status: 'PENDING', expiresAt: new Date(NOW.getTime() + 60_000), reasons: [] },
    controls: { monitoringEnabled: true, newTradingEnabled: true, emergencyStop: false, dailyLockUntil: null },
    risk: DEFAULT_RISK, account: { equity: 10_000, freeMargin: 10_000, currency: 'USD', leverage: 200 },
    quote: { source: 'EXNESS', bid: 4319.8, ask: 4320, at: NOW, open: true }, contract: { ...spec, tradable: true, minStopTicks: 0 },
    costs: { commissionPerLot: 0, slippage: 0 }, day: { startEquity: 10_000, realized: 0 }, open: [], used: false, now: NOW,
  } as GateInput;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(o)) out[k] = v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) ? { ...(base as never)[k] as object, ...v } : v;
  return out as unknown as GateInput;
}
const run = (o: Over = {}) => checkTrade(input(o));
const failed = (o: Over) => run(o).checks.filter((c) => c.result !== 'ok').map((c) => c.id);

it('stops for the day after two losing trades', () => {
  expect(run({ losses: 1 } as never).outcome).toBe('PASS');
  expect(failed({ losses: 2 } as never)).toEqual(['losses']);
});

describe('a size fixed by the owner', () => {
  const risk = { fixedLots: { XAUUSD: 0.02, BTCUSD: 0.03 } }, account = (n: number) => ({ account: { equity: n, freeMargin: n }, day: { startEquity: n } });
  it('is used instead of the percentage, on every balance', () => {
    expect(run({ risk })).toMatchObject({ outcome: 'PASS', volume: 0.02, risk: 18 });
    expect(run({ risk, ...account(100_000) })).toMatchObject({ outcome: 'PASS', volume: 0.02 });
    // 0.25% of 4000 is 10 dollars. The percentage would allow 0.01 lots.
    expect(run({ risk, ...account(4000) })).toMatchObject({ outcome: 'PASS', volume: 0.02, risk: 18 });
  });
  it('is never made smaller: over a limit there is no trade', () => {
    expect(failed({ risk, ...account(3500) })).toEqual(['size']);
    expect(failed({ risk, open: [{ risk: 40, exposure: 1000 }] })).toEqual(['size']);
    expect(failed({ risk: { ...risk, maxLeverage: 1, maxCombinedRiskPct: 5 }, ...account(5000) })).toEqual(['leverage']);
    expect(failed({ risk, contract: { minLot: 0.1, lotStep: 0.1 } })).toEqual(['lots']);
  });
  it('fits a balance of 1000 with the limits the owner chose for it', () => {
    const own = { fixedLots: { XAUUSD: 0.02, BTCUSD: 0.02 }, maxCombinedRiskPct: 3, maxDailyLossPct: 4 }, costs = { slippage: 0.2 };
    expect(riskConfigSchema.safeParse({ ...DEFAULT_RISK, ...own }).success).toBe(true);
    expect(run({ risk: own, costs, ...account(1000) })).toMatchObject({ outcome: 'PASS', volume: 0.02 });
    // Next to a Bitcoin trade, and after a gold trade that was lost.
    expect(run({ risk: own, costs, ...account(1000), open: [{ risk: 7.2, exposure: 1200 }] }).outcome).toBe('PASS');
    expect(run({ risk: own, costs, account: { equity: 981, freeMargin: 981 }, day: { startEquity: 1000, realized: -19 } }).outcome).toBe('PASS');
  });
  it('leaves other markets on the percentage and refuses absurd sizes', () => {
    expect(run({ risk: { fixedLots: { BTCUSD: 0.03 } } }).volume).toBe(run().volume);
    expect(riskConfigSchema.safeParse({ ...DEFAULT_RISK, fixedLots: { XAUUSD: 11 } }).success).toBe(false);
    expect(riskConfigSchema.parse({ ...DEFAULT_RISK, fixedLots: undefined }).fixedLots).toEqual({});
  });
});

describe('stop distance', () => {
  it('uses the owner\'s distance on both sides, and keeps the signal\'s stop where there is none', () => {
    const d = DEFAULT_RISK.stopDistances;
    expect(stopPlan(gold, d)).toEqual({ own: true, distance: 9, stop: 4311 });
    expect(stopPlan({ ...gold, instrument: 'BTCUSD', direction: 'SELL', entryMin: 47455, entryMax: 47455 }, d)).toEqual({ own: true, distance: 350, stop: 47805 });
    expect(stopPlan({ ...gold, entryMin: null, entryMax: null }, d)).toEqual({ own: true, distance: 9, stop: null });
    expect(stopPlan({ ...gold, instrument: 'EURUSD', entryMin: 1.085, entryMax: 1.085, stopLoss: 1.082 }, d)).toEqual({ own: false, distance: 0.003, stop: 1.082 });
  });
});

describe('breakeven', () => {
  const d = DEFAULT_RISK.breakevenDistances;
  const buy = { instrument: 'XAUUSD', direction: 'BUY' as const, entry: 4320, stop: 4311, price: 4330 };
  const sell = { instrument: 'BTCUSD', direction: 'SELL' as const, entry: 60000, stop: 60350, price: 59500 };
  it('moves the stop to the entry after 100 pips on gold and 500 points on Bitcoin', () => {
    expect(breakevenStop(buy, d)).toBe(4320);
    expect(breakevenStop({ ...buy, price: 4329.99 }, d)).toBeNull();
    expect(breakevenStop(sell, d)).toBe(60000);
    expect(breakevenStop({ ...sell, price: 59500.01 }, d)).toBeNull();
    expect(breakevenStop({ ...sell, price: 60600 }, d)).toBeNull();
    expect(breakevenStop({ ...buy, entry: 4320.1, price: 4330.1 }, d)).toBe(4320.1); // no rounding noise
  });
  it('never moves a stop back, and leaves other markets and unusable prices alone', () => {
    expect(breakevenStop({ ...buy, stop: 4320 }, d)).toBeNull();
    expect(breakevenStop({ ...buy, stop: 4325, price: 4340 }, d)).toBeNull();
    expect(breakevenStop({ ...sell, stop: 59800, price: 59000 }, d)).toBeNull();
    expect(breakevenStop({ ...buy, stop: null }, d)).toBe(4320);
    expect(breakevenStop({ ...buy, instrument: 'EURUSD' }, d)).toBeNull();
    expect(breakevenStop({ ...buy, price: NaN }, d)).toBeNull();
  });
  it('refuses a distance of zero or less', () => {
    for (const v of [0, -10]) expect(riskConfigSchema.safeParse({ ...DEFAULT_RISK, breakevenDistances: { XAUUSD: v } }).success).toBe(false);
  });
});

describe('position size', () => {
  it.each([
    // equity 10,000 at 0.25% is 25: 9 dollars on 100 ounces is 900 a lot.
    [{ budget: 25, distance: 9, spec }, 0.02, 18],
    [{ budget: 27, distance: 9, spec }, 0.03, 27],
    [{ budget: 25, distance: 350, spec: USUAL_CONTRACTS.BTCUSD! }, 0.07, 24.5],
    [{ budget: 27, distance: 9, spec, commissionPerLot: 7 }, 0.02, 18.14],
    [{ budget: 27, distance: 9, spec, slippage: 1 }, 0.02, 20],
    [{ budget: 1e9, distance: 9, spec }, 50, 45_000],
    [{ budget: 1000, distance: 9, spec: { ...spec, minLot: 0.1, lotStep: 0.1 } }, 1.1, 990],
    [{ budget: 100, distance: 0.003, spec: { ...spec, tickSize: 0.00001, tickValue: 1 } }, 0.33, 99],
  ])('%#: rounds down and includes costs', (o, volume, risk) => { expect(sizePosition(o)).toMatchObject({ volume, risk }); });

  it('gives no size instead of a too large one', () => {
    expect(sizePosition({ budget: 8.99, distance: 9, spec })).toEqual({ volume: 0, risk: 0, smallestRisk: 9 });
    for (const bad of [{ budget: NaN }, { distance: 0 }, { distance: NaN }, { spec: { ...spec, lotStep: 0 } }, { spec: { ...spec, tickSize: 0 } }, { budget: -5 }, { maxVolume: 0 }]) {
      expect(sizePosition({ budget: 100, distance: 9, spec, ...bad }).volume, JSON.stringify(bad)).toBe(0);
    }
  });

  it('never risks more than the budget, for thousands of random cases', () => {
    let seed = 1;
    const rnd = (a: number, b: number) => a + ((seed = (seed * 48271) % 2147483647) / 2147483647) * (b - a);
    for (let i = 0; i < 5000; i++) {
      const lotStep = [0.01, 0.1, 1, 0.001][i % 4]!, o = { budget: rnd(0.5, 5000), distance: rnd(0.0005, 900), commissionPerLot: rnd(0, 15), slippage: rnd(0, 2), spec: { tickSize: 0.01, tickValue: rnd(0.001, 5), minLot: lotStep, maxLot: null, lotStep } };
      const s = sizePosition(o), perLot = ((o.distance + o.slippage) / 0.01) * o.spec.tickValue + o.commissionPerLot;
      expect(s.volume * perLot).toBeLessThanOrEqual(o.budget * (1 + 1e-6));
      if (s.volume) expect((s.volume + lotStep) * perLot).toBeGreaterThan(o.budget * (1 - 1e-6));
    }
  });
});

describe('checks before a trade', () => {
  it('passes a good trade with the owner\'s stop and the right size', () => {
    expect(run()).toMatchObject({ outcome: 'PASS', entry: 4320, stop: 4311, volume: 0.02, risk: 18 });
    expect(run({ signal: { direction: 'SELL', stopLoss: 4325, takeProfit: [4305] } })).toMatchObject({ outcome: 'PASS', entry: 4319.8, stop: 4328.8, volume: 0.02 });
  });

  it.each<[string, Over, string]>([
    ['emergency stop', { controls: { emergencyStop: true } }, 'emergency'],
    ['new trading off', { controls: { newTradingEnabled: false } }, 'switch'],
    ['daily lock', { controls: { dailyLockUntil: '2026-12-29T00:00:00Z' } }, 'lock'],
    ['not approved', { signal: { status: 'NEEDS_APPROVAL' } }, 'state'],
    ['expired', { signal: { expiresAt: NOW } }, 'age'],
    ['second trade for one signal', { used: true }, 'repeat'],
    ['blocked market', { risk: { blockedInstruments: ['XAUUSD'] } }, 'blocked'],
    ['no stop in the signal', { signal: { stopLoss: null } }, 'complete'],
    ['no target', { signal: { takeProfit: [] } }, 'complete'],
    ['closed market', { quote: { open: false } }, 'market'],
    ['not tradable', { contract: { tradable: false } }, 'market'],
    ['price from elsewhere', { quote: { source: 'BINANCE' as 'EXNESS' } }, 'source'],
    ['old price', { quote: { at: new Date(NOW.getTime() - 11_000) } }, 'quote'],
    ['price without a time', { quote: { at: new Date(NaN) } }, 'quote'],
    ['price from the future', { quote: { at: new Date(NOW.getTime() + 60_000) } }, 'quote'],
    ['crossed price', { quote: { ask: 4319 } }, 'data'],
    ['missing price', { quote: { bid: NaN } }, 'data'],
    ['no equity', { account: { equity: 0 } }, 'data'],
    ['missing contract', { contract: { tickValue: NaN } }, 'data'],
    ['stop too near for the broker', { contract: { minStopTicks: 1000 } }, 'stop_near'],
    ['too late', { quote: { bid: 4322.3, ask: 4322.5 } }, 'drift'],
    ['spread', { quote: { bid: 4318, ask: 4320 } }, 'spread'],
    ['too many trades', { open: [{ risk: 1, exposure: 1 }, { risk: 1, exposure: 1 }] }, 'trades'],
    ['open trade without a stop', { open: [{ risk: null, exposure: 1 }] }, 'open_stops'],
    ['unknown start of the day', { day: null }, 'day'],
    ['daily loss', { account: { equity: 9900 } }, 'daily_loss'],
    ['account too small', { account: { equity: 3000 }, day: { startEquity: 3000 } }, 'size'],
    ['combined risk used up', { open: [{ risk: 45, exposure: 1 }] }, 'size'],
    ['daily budget used up', { day: { realized: -95 }, account: { equity: 9905 } }, 'size'],
    ['no margin', { account: { freeMargin: 10 } }, 'leverage'],
    ['leverage used up', { open: [{ risk: 1, exposure: 99_000 }] }, 'leverage'],
  ])('blocks: %s', (_name, over, id) => {
    const d = run(over);
    expect(d.outcome).toBe('BLOCK');
    expect(d.checks.filter((c) => c.result === 'no').map((c) => c.id)).toEqual([id]);
    if (['size', 'leverage'].includes(id)) expect(d.volume).toBeNull();
  });

  it('blocks when the price already reached the signal\'s stop or a target', () => {
    expect(failed({ quote: { bid: 4315, ask: 4315.2 } })).toEqual(['invalid']);
    expect(failed({ quote: { bid: 4335, ask: 4335.2 } })).toContain('target');
    expect(failed({ signal: { direction: 'SELL', stopLoss: 4325, takeProfit: [4305] }, quote: { bid: 4324.9, ask: 4325.1 } })).toContain('invalid');
  });

  it('places limit and stop orders only while the price has not passed them', () => {
    const limit = { entryType: 'LIMIT' as const, entryMin: 4310, entryMax: 4312, stopLoss: 4300 };
    expect(run({ signal: limit })).toMatchObject({ outcome: 'PASS', entry: 4312, stop: 4303 });
    expect(failed({ signal: limit, quote: { bid: 4311.8, ask: 4312 } })).toEqual(['drift']);
    const stop = { entryType: 'STOP' as const, entryMin: 4322, entryMax: 4324 };
    expect(run({ signal: stop })).toMatchObject({ outcome: 'PASS', entry: 4322, stop: 4313 });
    expect(failed({ signal: stop, quote: { bid: 4321.9, ask: 4322.1 } })).toEqual(['drift']);
    expect(failed({ signal: { ...limit, direction: 'SELL', entryMin: 4330, entryMax: 4332, stopLoss: 4340, takeProfit: [4310] } })).toEqual([]);
  });

  it('asks about a near target or a market without a distance, unless exactly that was approved', () => {
    const near = { takeProfit: [4325, 4340] };
    expect(run({ signal: near })).toMatchObject({ outcome: 'ASK' });
    expect(failed({ signal: near })).toEqual(['reward']);
    expect(run({ signal: { ...near, status: 'APPROVED', reasons: ['target_close'] } }).outcome).toBe('PASS');
    expect(run({ signal: { ...near, status: 'APPROVED', reasons: ['ambiguous'] } }).outcome).toBe('ASK');
    expect(failed({ risk: { stopDistances: {} } })).toEqual(['stop_rule']);
    expect(run({ risk: { stopDistances: {} } })).toMatchObject({ outcome: 'ASK', stop: 4315 });
  });

  it('shrinks the size for open risk and losses, and never grows it after a loss or a win', () => {
    const big = { account: { equity: 100_000, freeMargin: 100_000 }, day: { startEquity: 100_000 } };
    expect(run(big).volume).toBe(0.27);
    expect(run({ ...big, open: [{ risk: 400, exposure: 1 }] })).toMatchObject({ volume: 0.11, risk: 99 });
    expect(run({ ...big, day: { startEquity: 100_000, realized: -900 }, account: { equity: 99_100, freeMargin: 99_100 } })).toMatchObject({ volume: 0.11 });
    expect(run({ ...big, day: { startEquity: 100_000, realized: 5000 } }).volume).toBe(0.27);
    expect(run({ ...big, risk: { maxLeverage: 1 }, open: [{ risk: 1, exposure: 57_000 }] }).volume).toBe(0.09);
  });

  it('rounds the stop towards the entry, so the loss cannot grow', () => {
    const half = { contract: { tickSize: 0.5, tickValue: 50 }, quote: { bid: 4320, ask: 4320.3 } };
    expect(run(half)).toMatchObject({ stop: 4311.5 });
    expect(run({ ...half, signal: { direction: 'SELL', stopLoss: 4325, takeProfit: [4300] }, quote: { bid: 4320.3, ask: 4320.6 } })).toMatchObject({ stop: 4329 });
  });
});

describe('with the database', () => {
  let ctx: Awaited<ReturnType<typeof startApp>>, engine: SignalEngine, risk: RiskEngine, settings: SettingsService, xau: string, n = 0;
  let api: Awaited<ReturnType<typeof ownerClient>>['api'];
  beforeAll(async () => { ctx = await startApp(); ({ api } = await ownerClient(ctx.app)); });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await ctx.db.query(`SET session_replication_role = replica; DELETE FROM deals; DELETE FROM positions; DELETE FROM orders; DELETE FROM risk_checks; DELETE FROM risk_days; DELETE FROM instruments;
      DELETE FROM signal_events; DELETE FROM approvals; DELETE FROM signals; DELETE FROM extractions; DELETE FROM source_events; DELETE FROM audit_logs; SET session_replication_role = origin`);
    await ctx.db.query('UPDATE settings SET emergency_stop=false, daily_lock_until=NULL, mode=\'DEMO_AUTO\', new_trading_enabled=true, risk=$1', [DEFAULT_RISK]);
    settings = new SettingsService(ctx.db, ctx.bus);
    risk = new RiskEngine(ctx.db, settings);
    engine = new SignalEngine(ctx.db, ctx.bus);
    xau = (await ctx.db.query(`INSERT INTO instruments (broker, symbol, min_lot, max_lot, lot_step, tick_size, tick_value, tradable) VALUES ('EXNESS','XAUUSD',0.01,50,0.01,0.01,1,true) RETURNING id`)).rows[0].id;
  });
  const send = async (text: string, source: 'TELEGRAM' | 'REPLAY' = 'TELEGRAM') => { await engine.ingest({ source, channelId: 'vip', externalId: String(++n), text, occurredAt: new Date() }); await engine.drain(); return (await listSignals(ctx.db, { limit: 1 }))[0]!; };
  const live = (equity = 10_000) => ({ environment: 'PAPER' as const, instrumentId: xau, account: { equity, freeMargin: equity, currency: 'USD', leverage: 200 }, costs: { commissionPerLot: 0, slippage: 0 }, quote: { source: 'EXNESS' as const, bid: 4319.8, ask: 4320, at: new Date(), open: true } });
  type Q = Parameters<Parameters<typeof transaction>[1]>[0];
  const order = (q: Q, c: { id: string; stop: number | null; volume: number | null }, signalId: string, o: { volume?: number; stop?: number } = {}) => q.query(
    `INSERT INTO orders (execution_key, environment, signal_id, risk_check_id, instrument_id, direction, type, volume, stop_loss, status) VALUES ($1,'PAPER',$2,$3,$4,'BUY','MARKET',$5,$6,'CREATED')`,
    [String(++n), signalId, c.id, xau, o.volume ?? c.volume ?? 0.01, o.stop ?? c.stop ?? 4311]);
  const GOLD = 'Gold buy now 4320 SL 4315 TP 4335';

  it('asks about near targets and markets without a distance, and keeps the original stop', async () => {
    expect(await send(GOLD)).toMatchObject({ status: 'PENDING', stopLoss: 4315, reasons: [] });
    expect(await send('Gold sell now 4400 SL 4405 TP 4395 4380')).toMatchObject({ status: 'NEEDS_APPROVAL', stopLoss: 4405, reasons: expect.arrayContaining([expect.objectContaining({ code: 'target_close' })]) });
    expect(await send('Sell EURUSD now 1.0850 SL 1.0880 TP 1.0800')).toMatchObject({ status: 'NEEDS_APPROVAL', reasons: [{ code: 'stop_no_rule' }] });
  });

  it('judges waiting signals again when the limits change', async () => {
    await send('Sell EURUSD now 1.0850 SL 1.0880 TP 1.0800');
    await send(GOLD);
    const put = (o: object) => api('PUT', '/api/settings/risk', { ...DEFAULT_RISK, ...o });
    const states = async () => Object.fromEntries((await listSignals(ctx.db, { limit: 9 })).map((s) => [s.instrument, s.status]));
    expect((await put({ stopDistances: { XAUUSD: 9, EURUSD: 0.002 } })).status).toBe(200);
    expect(await states()).toEqual({ EURUSD: 'PENDING', XAUUSD: 'PENDING' });
    expect(await listApprovals(ctx.db)).toEqual([]);
    await put({ stopDistances: { XAUUSD: 20, EURUSD: 0.002 }, blockedInstruments: ['EURUSD'] });
    expect(await states()).toEqual({ EURUSD: 'REJECTED', XAUUSD: 'NEEDS_APPROVAL' });
    const [a] = await listApprovals(ctx.db);
    expect((await api('POST', `/api/approvals/${a!.id}/approve`, { version: a!.signal!.version })).status).toBe(200);
    await put({ stopDistances: { XAUUSD: 21 } });
    expect((await states()).XAUUSD).toBe('APPROVED'); // the same question, already answered
    await put({ stopDistances: {} });
    expect((await states()).XAUUSD).toBe('NEEDS_APPROVAL');
  });

  it('records every check for good and allows one order for it', async () => {
    const s = await send(GOLD);
    await risk.observe('PAPER', 10_000);
    await transaction(ctx.db, async (tx) => {
      const c = await risk.check(tx, { signalId: s.id, ...live() });
      expect(c).toMatchObject({ outcome: 'PASS', stop: 4311, volume: 0.02, risk: 18 });
      await order(tx, c, s.id);
    });
    const again = await transaction(ctx.db, (tx) => risk.check(tx, { signalId: s.id, ...live() }));
    expect(again.checks.filter((c) => c.result === 'no').map((c) => c.id)).toEqual(['repeat']);
    expect((await ctx.db.query('SELECT passed, risk_amount::float8 AS r FROM risk_checks ORDER BY created_at')).rows).toEqual([{ passed: true, r: 18 }, { passed: false, r: 18 }]);
    await expect(ctx.db.query('DELETE FROM risk_checks')).rejects.toThrow(/not allowed/);
  });

  it('lets the database refuse an order that went around the check', async () => {
    const s = await send(GOLD);
    await risk.observe('PAPER', 10_000);
    const attempt = (o: { volume?: number; stop?: number }, before = async (_q: Q) => {}) => transaction(ctx.db, async (tx) => { const c = await risk.check(tx, { signalId: s.id, ...live() }); await before(tx); await order(tx, c, s.id, o); });
    await expect(attempt({ volume: 0.03 })).rejects.toThrow(/own passed risk check/);
    await expect(attempt({ stop: 4300 })).rejects.toThrow(/own passed risk check/);
    await expect(attempt({}, async (q) => { await q.query('UPDATE settings SET emergency_stop=true, new_trading_enabled=false'); })).rejects.toThrow(/not allowed/);
    await expect(attempt({}, async (q) => { await q.query("UPDATE instruments SET broker='OTHER'"); })).rejects.toThrow(/Only Exness/);
    await expect(order(ctx.db, { id: '00000000-0000-0000-0000-000000000000', stop: 4311, volume: 0.01 }, s.id)).rejects.toThrow(/own passed risk check/);
    await attempt({ volume: 0.01 });
    await expect(ctx.db.query('UPDATE orders SET volume = 1')).rejects.toThrow(/cannot be changed/);
    await ctx.db.query("UPDATE orders SET status = 'SUBMITTED'");
  });

  it('refuses other brokers\' instruments, and test messages on the demo account', async () => {
    const s = await send(GOLD, 'REPLAY');
    await expect(transaction(ctx.db, (tx) => risk.check(tx, { signalId: s.id, ...live(), environment: 'DEMO' }))).rejects.toThrow(/Test messages/);
    await ctx.db.query("UPDATE instruments SET broker='BINANCE'");
    await expect(transaction(ctx.db, (tx) => risk.check(tx, { signalId: s.id, ...live() }))).rejects.toThrow(/Only Exness/);
  });

  it('counts what is open and lost, and two trades at once cannot share a budget', async () => {
    const ids = [(await send(GOLD)).id, (await send('Gold buy now 4319 SL 4314 TP 4336', 'REPLAY')).id, (await send('Gold buy now 4318.5 SL 4313 TP 4337', 'TELEGRAM')).id];
    await ctx.db.query("UPDATE signals SET status='PENDING'");
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, maxOpenTrades: 5 }]);
    await risk.observe('PAPER', 10_000);
    const done = await Promise.all(ids.map((signalId) => transaction(ctx.db, async (tx) => { const c = await risk.check(tx, { signalId, ...live() }); if (c.outcome === 'PASS') await order(tx, c, signalId); return c; })));
    // 0.5% of 10,000 is 50: 18 + 18 leaves 14, enough for one ounce.
    expect(done.map((d) => d.risk ?? 0).sort((a, b) => b - a)).toEqual([18, 18, 9]);

    await ctx.db.query("UPDATE orders SET status='CANCELLED'");
    await ctx.db.query(`WITH p AS (INSERT INTO positions (environment, instrument_id, direction, volume_opened, volume_open, entry_price, stop_loss, opened_at, closed_at) VALUES
      ('PAPER',$1,'BUY',0.04,0.04,4320,4311,now(),NULL), ('PAPER',$1,'BUY',0.04,0,4320,4311,now(),now()) RETURNING id, closed_at)
      INSERT INTO deals (position_id, kind, reason, volume, price, pnl, commission, executed_at) SELECT id, 'CLOSE', 'STOP', 0.04, 4311, -36, -4, now() FROM p WHERE closed_at IS NOT NULL`, [xau]);
    const c = await transaction(ctx.db, (tx) => risk.check(tx, { signalId: ids[0]!, ...live(9960) }));
    expect(c.checks.find((x) => x.id === 'size')!.message).toContain('13.80'); // 49.80 combined, minus 36 open
    await ctx.db.query('UPDATE positions SET stop_loss = NULL WHERE closed_at IS NULL');
    expect((await transaction(ctx.db, (tx) => risk.check(tx, { signalId: ids[0]!, ...live(9960) }))).checks.filter((x) => x.result === 'no').map((x) => x.id)).toEqual(['open_stops']);
  });

  it('locks at the daily loss limit until a person unlocks it the next day', async () => {
    expect(await risk.observe('PAPER', 10_000)).toEqual({ locked: false });
    expect(await risk.observe('PAPER', 9_900.01)).toEqual({ locked: false });
    expect(await risk.observe('PAPER', 9_900)).toEqual({ locked: true });
    expect((await getSettings(ctx.db)).controls).toMatchObject({ newTradingEnabled: false, dailyLockUntil: nextReset(new Date(), 0).toISOString() });
    // A recovery does not unlock, nor does raising the limit, moving the reset hour or the switch.
    await risk.observe('PAPER', 10_500);
    await api('PUT', '/api/settings/risk', { ...DEFAULT_RISK, maxDailyLossPct: 5, dailyResetHourUtc: (new Date().getUTCHours() + 1) % 24 });
    expect((await api('PUT', '/api/controls/new-trading', { enabled: true })).body.error).toMatch(/locked after the daily loss limit/);
    expect((await api('POST', '/api/controls/daily-lock/release')).body.error).toMatch(/not ended yet/);
    await expect(ctx.db.query('UPDATE settings SET new_trading_enabled = true')).rejects.toThrow(/check constraint/);
    expect((await ctx.db.query("SELECT 1 FROM audit_logs WHERE event='DAILY_LOCK'")).rowCount).toBe(1);
    // The next day.
    await ctx.db.query("UPDATE settings SET daily_lock_until = now() - interval '1 second'");
    expect((await api('PUT', '/api/controls/new-trading', { enabled: true })).status).toBe(409);
    expect((await api('POST', '/api/controls/daily-lock/release')).body.controls).toMatchObject({ dailyLockUntil: null, newTradingEnabled: false });
    expect((await api('PUT', '/api/controls/new-trading', { enabled: true })).status).toBe(200);
  });

  it('starts one day at a time, and a changed reset hour does not give a new budget', async () => {
    const at = (h: number, d = 28) => new Date(Date.UTC(2026, 11, d, h, 30));
    expect(nextReset(at(10), 0).toISOString()).toBe('2026-12-29T00:00:00.000Z');
    expect(nextReset(at(10), 22).toISOString()).toBe('2026-12-28T22:00:00.000Z');
    await Promise.all([1, 2, 3].map(() => risk.observe('PAPER', 10_000, at(10))));
    await ctx.db.query(`UPDATE settings SET risk = risk || '{"dailyResetHourUtc": 11}'`);
    expect(await risk.observe('PAPER', 9_950, at(12))).toEqual({ locked: false });
    expect((await ctx.db.query('SELECT 1 FROM risk_days')).rowCount).toBe(1);
    expect(await risk.observe('PAPER', 9_950, at(1, 29))).toEqual({ locked: false }); // a new day, counted from 9,950
    expect(await risk.observe('PAPER', 9_870, at(2, 29))).toEqual({ locked: false });
    expect(await risk.observe('PAPER', 9_850, at(3, 29))).toEqual({ locked: true });
    await expect(risk.observe('PAPER', NaN)).rejects.toThrow(/not a number/);
  });
});
