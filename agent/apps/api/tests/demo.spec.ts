import { DEFAULT_RISK } from '@agent/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Command, TradingReport } from '../src/demo/engine.js';
import { SignalEngine } from '../src/signals/engine.js';
import { client, ownerClient, startApp, testConfig } from './helpers.js';
import { CLOCK, StandInLink } from './price-link.js';

const KEY = 'a'.repeat(16);
/** A STAND-IN for the demo account in MetaTrader 5. No order here ever reaches a broker. */
class Broker {
  key = KEY; hedging = true; blocked: string | null = null; equity = 10_000;
  results: TradingReport['results'] = [];
  trades = new Map<number, { ticket: string; side: string; volume: number; stop: number; target: number; price: number; deals: TradingReport['trades'][number]['deals'] }>();
  got: Command[] = [];
  /** What happens to the next order: carried out, silently carried out, or lost. */
  mode: 'normal' | 'silent' | 'lost' = 'normal';
  n = 100;
  constructor(private readonly find: () => { magic: number; position: string | null; known: number }[]) {}
  report(): TradingReport {
    return { key: this.key, hedging: this.hedging, blocked: this.blocked, equity: this.equity, freeMargin: this.equity, results: this.results.splice(0),
      positions: [...this.trades].filter(([, t]) => t.volume > 0).map(([magic, t]) => ({ ticket: t.ticket, magic, volume: t.volume, stop: t.stop, target: t.target, price: t.price, profit: 7, swap: 0 })),
      trades: this.find().map((f) => { const t = this.trades.get(f.magic); return { magic: f.magic, position: t?.ticket ?? null, deals: t?.deals ?? [] }; }) };
  }
  deal(magic: number, side: 'IN' | 'OUT', volume: number, price: number, profit = 0, reason = 3) {
    const t = this.trades.get(magic)!;
    t.deals.push({ ticket: String(++this.n), side, volume, price, profit, costs: 0, swap: 0, reason, t: Date.now() + CLOCK });
    if (side === 'OUT') t.volume = Math.round((t.volume - volume) * 100) / 100;
  }
  carryOut(list: Command[]) {
    for (const c of list) {
      this.got.push(c);
      if (this.mode === 'lost') continue;
      if (c.kind === 'OPEN') { this.trades.set(c.magic, { ticket: String(++this.n), side: c.side, volume: c.volume, stop: c.stop, target: c.target, price: c.price, deals: [] }); this.deal(c.magic, 'IN', c.volume, c.price); }
      else if (c.kind === 'CLOSE') this.deal(c.magic, 'OUT', c.volume, 4330, 20);
      else Object.assign(this.trades.get(c.magic)!, { stop: c.stop, target: c.target });
      this.results.push({ id: c.id, status: this.mode === 'silent' ? 'UNCERTAIN' : 'DONE', message: this.mode === 'silent' ? 'No answer' : '' });
    }
  }
}

let ctx: Awaited<ReturnType<typeof startApp>>, app: Awaited<ReturnType<typeof buildApp>>, api: ReturnType<typeof client>, cookie: string, engine: SignalEngine, link: StandInLink, broker: Broker, n = 0;
beforeAll(async () => { ctx = await startApp(); ({ cookie } = await ownerClient(ctx.app)); });
afterAll(async () => { await app?.close(); await ctx.close(); });
const restart = async () => { await app?.close(); app = await buildApp({ config: testConfig(), db: ctx.db, bus: ctx.bus }); api = client(app, cookie); };
beforeEach(async () => {
  await ctx.db.query(`SET session_replication_role = replica; TRUNCATE signal_events, approvals, deals, positions, orders, risk_checks, risk_days, trade_actions, replays, quotes, paper_accounts, signals, extractions, source_events, audit_logs, instruments CASCADE; SET session_replication_role = origin;
    UPDATE integrations SET config = '{}' WHERE id = 'EXNESS'; UPDATE settings SET mode='DEMO_AUTO', emergency_stop=false, daily_lock_until=NULL, new_trading_enabled=true, demo_orders=false`);
  await ctx.db.query('UPDATE settings SET risk = $1', [DEFAULT_RISK]);
  engine = new SignalEngine(ctx.db, ctx.bus);
  await restart();
  link = new StandInLink(() => app);
  broker = new Broker(() => link.wanted.trading.find);
  link.trading = () => broker.report();
  link.price('XAUUSDm', 4319.8, 4320).price('BTCUSDm', 60000, 60010).price('EURUSDm', 1.085, 1.0851);
  await deliver(3);
});
const deliver = async (times = 1) => { for (let i = 0; i < times; i++) { await link.deliver(); broker.carryOut(link.wanted.trading.commands); } };
const move = async (bid: number, times = 1) => { link.price('XAUUSDm', bid); await deliver(times); };
const on = () => api('PUT', '/api/settings/demo-orders', { enabled: true });
const send = async (text: string) => { await engine.ingest({ source: 'TELEGRAM', channelId: 'vip', channel: 'VIP', externalId: String(++n), text, occurredAt: new Date() }); await engine.drain(); };
const demo = async (state = 'open') => (await api('GET', `/api/positions?state=${state}&environment=DEMO`)).body.positions;
const status = async () => (await ctx.db.query("SELECT status, error FROM orders WHERE environment='DEMO'")).rows[0];
const logs = async (event: string) => (await ctx.db.query('SELECT message FROM audit_logs WHERE event=$1 ORDER BY id', [event])).rows.map((r) => r.message as string);
/** Lets the engine compare again without waiting for its pause between two changes. */
const settle = async () => { await restart(); link.wanted = { ...link.wanted, catalogue: true }; await deliver(3); };
const GOLD = 'Gold buy now 4320 SL 4315 TP 4329.5 4340';

describe('orders on the demo account', () => {
  it('are off until the owner switches them on, and need a program and an account that can', async () => {
    await send(GOLD);
    await deliver(3);
    expect(broker.got).toEqual([]);
    link.trading = null;
    await restart();
    await link.deliver();
    expect((await on()).body.error).toMatch(/Download the program/);
    link.trading = () => broker.report();
    broker.blocked = 'Switch on Algo Trading in the toolbar of MetaTrader 5.';
    link.wanted = { ...link.wanted, catalogue: true };
    await deliver(2);
    expect((await on()).body.error).toMatch(/Algo Trading/);
    broker.blocked = null; broker.hedging = false;
    await deliver();
    expect((await on()).status).toBe(409);
    broker.hedging = true;
    await deliver();
    expect((await on()).body).toMatchObject({ demoOrders: true });
    // The database refuses too, whatever the code does.
    await api('PUT', '/api/settings/demo-orders', { enabled: false });
    const tx = await ctx.db.connect();
    try {
      await tx.query('BEGIN; ALTER TABLE orders DISABLE TRIGGER orders_guard');
      await expect(tx.query("INSERT INTO orders (execution_key, environment, instrument_id, direction, type, volume, stop_loss, status) SELECT 'x','DEMO',id,'BUY','MARKET',1,1,'CREATED' FROM instruments LIMIT 1")).rejects.toThrow(/switched off/);
    } finally { await tx.query('ROLLBACK'); tx.release(); }
  });

  it('open at the candle close when the owner wants no retest, measured from that close', async () => {
    await ctx.db.query('UPDATE settings SET risk = $1', [{ ...DEFAULT_RISK, telegramCloseOnly: true }]);
    await on();
    await send('Gold sell 4325 SL 4335 TP 4290 M5');
    await ctx.db.query("UPDATE signals SET signalled_at = signalled_at - interval '45 minutes'");
    // The close is 5 below the level, further than a trade at the level itself could be away.
    const at = Math.floor(Date.now() / 300_000) * 300_000;
    link.candles['XAUUSDm 5m'] = [[at - 600_000, 4328, 4330, 4326, 4328, 1], [at - 300_000, 4328, 4328, 4319, 4320, 1], [at, 4320, 4320, 4319, 4319.8, 1]];
    await settle(); await settle();
    expect(broker.got).toMatchObject([{ kind: 'OPEN', side: 'SELL', target: 4290 }]);
    expect((broker.got[0] as { stop: number }).stop).toBeCloseTo(4328.8, 0);
    expect(await status()).toMatchObject({ status: 'FILLED' });
  });

  it('follow the paper trade: open once, move to breakeven, take part profit, close', async () => {
    await on();
    await send(GOLD);
    await deliver();
    expect(broker.got).toHaveLength(1);
    const open = broker.got[0] as Extract<Command, { kind: 'OPEN' }>;
    expect(open).toMatchObject({ kind: 'OPEN', symbol: 'XAUUSDm', side: 'BUY', stop: 4311, target: 4340, account: KEY });
    await deliver(3);
    expect(broker.got).toHaveLength(1);
    expect(await status()).toMatchObject({ status: 'FILLED' });
    expect((await demo())[0]).toMatchObject({ environment: 'DEMO', volumeOpen: open.volume, stopLoss: 4311, openPnl: 7 });
    // First target: half is closed, and at +10 the stop goes to the entry.
    await move(4329.6, 2);
    expect(broker.got[1]).toMatchObject({ kind: 'CLOSE', has: open.volume, volume: 0.01 });
    await move(4331.5);
    await settle();
    expect(broker.got.at(-1)).toMatchObject({ kind: 'MODIFY' });
    expect((broker.got.at(-1) as { stop: number }).stop).toBeGreaterThanOrEqual(4320);
    // The dashboard shows the stop that MetaTrader has now.
    expect((await demo())[0].stopLoss).toBe((broker.got.at(-1) as { stop: number }).stop);
    await api('POST', `/api/positions/${(await demo())[0].id}/close`);
    await settle();
    expect(broker.got.at(-1)).toMatchObject({ kind: 'CLOSE', volume: 0.01 });
    const [done] = await demo('closed');
    expect(done).toMatchObject({ volumeOpen: 0, realizedPnl: 40, closeReason: 'OWNER' });
    // Paper results stay apart.
    expect((await api('GET', '/api/overview')).body.trades.total).toBe(0);
  });

  it('are never sent twice when no clear answer comes', async () => {
    await on();
    broker.mode = 'silent';
    await send(GOLD);
    await deliver(4);
    expect(broker.got.filter((c) => c.kind === 'OPEN')).toHaveLength(1);
    expect(await logs('DEMO_UNCERTAIN')).toHaveLength(1);
    expect(await status()).toMatchObject({ status: 'FILLED' }); // found by its mark
  });

  it('are given up when MetaTrader knows nothing about them for two minutes', async () => {
    await on();
    broker.mode = 'lost';
    await send(GOLD);
    await deliver(3);
    expect(await status()).toMatchObject({ status: 'SUBMITTED' });
    await ctx.db.query("UPDATE orders SET updated_at = now() - interval '3 minutes' WHERE environment='DEMO'");
    await deliver(3);
    expect(await status()).toMatchObject({ status: 'CANCELLED' });
    expect(broker.got).toHaveLength(1);
  });

  it('record a stop that the broker carried out, with the broker\'s own result', async () => {
    await on();
    await send(GOLD);
    await deliver(2);
    const magic = broker.got[0]!.magic;
    broker.deal(magic, 'OUT', (broker.got[0] as { volume: number }).volume, 4310.9, -18.2, 4);
    await deliver();
    expect((await demo('closed'))[0]).toMatchObject({ realizedPnl: -18.2, closeReason: 'STOP' });
  });

  it('stop at the emergency stop, while the open trade is still looked after', async () => {
    await on();
    await send(GOLD);
    await deliver(2);
    await api('POST', '/api/controls/emergency-stop');
    await send('Bitcoin buy now 60010 SL 59500 TP 61000');
    await deliver(3);
    expect(broker.got.filter((c) => c.kind === 'OPEN')).toHaveLength(1);
    await api('POST', `/api/positions/${(await demo())[0].id}/close`);
    await deliver(2);
    expect(await demo()).toEqual([]);
  });

  it('are switched off when another account is signed in', async () => {
    await on();
    broker.key = 'b'.repeat(16);
    await deliver(2);
    expect((await api('GET', '/api/settings')).body.demoOrders).toBe(false);
  });

  it('lock the day at the demo account\'s own loss limit', async () => {
    await on();
    await deliver();
    broker.equity = 9_890;
    await deliver();
    expect((await api('GET', '/api/settings')).body.controls.dailyLockUntil).not.toBeNull();
  });
});
