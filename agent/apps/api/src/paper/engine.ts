import { leadingStream } from '../youtube/store.js';
import { tidy, type Candle, type PaperCosts, type Signal } from '@agent/shared';
import { audit, writeAudit, type AuditInput } from '../audit.js';
import type { Bus } from '../bus.js';
import { transaction, type Db, type Queryable } from '../db/index.js';
import { HttpError } from '../errors.js';
import { candleLength, breakClose, closedBeyond, type CandleLength } from '../exness/candles.js';
import type { DemoEngine } from '../demo/engine.js';
import { lossesToday, type RiskEngine } from '../risk/engine.js';
import { lossStop } from '../risk/gate.js';
import { getSettings } from '../settings.js';
import { lockSignals, type SignalEngine } from '../signals/engine.js';
import { findSignals, type StoredSignal } from '../signals/store.js';
import { apply, carryOut, closeAtMarket, fillWaiting, money, nearestFirst, nextNight, nightsCharged, openAtMarket, profit, slippage, step, swapPerNight, type Action, type Effect, type Rules, type Side, type SwapTerms, type Tick, type Trade } from './sim.js';
import { paperAccount, paperFigures, type PaperAccount } from './store.js';

/** One delivery from the price link. */
export interface Feed {
  /** The current price of each instrument. `at`: when it was received. `t`: the broker's own time of it. */
  quotes: { instrumentId: string; bid: number; ask: number; open: boolean; at: Date; t: number; /** Why no new trade may open at this price. */ hold?: string }[];
  /** Every price move since the last delivery, for instruments with a trade. `t` is the broker's time. */
  ticks: { instrumentId: string; t: number; bid: number; ask: number }[];
  /** How far the broker's clock runs ahead of UTC, in milliseconds. */
  clock: number;
  /** More missed price moves follow, so the current price must not be acted on yet. */
  behind: boolean;
  /** Estimated Exness prices, while the owner's PC is not connected. */
  estimate?: { /** False: only look after trades that are open. */ enter: boolean };
}

type Broker = 'EXNESS' | 'ESTIMATE';
interface Spec { instrumentId: string; broker: Broker; symbol: string; contract: Rules['contract']; swap: SwapTerms | null }
interface Open extends Spec { id: string; signalId: string | null; orderId: string | null; trade: Trade; swap_: number; night: number; since: number }
interface Waiting extends Spec { id: string; signalId: string; name: string; direction: Side; type: 'LIMIT' | 'STOP'; price: number; stop: number; targets: number[]; volume: number; riskCheckId: string; version: number }

const SPEC = 'i.id AS instrument_id, i.broker, i.symbol, coalesce(i.name, i.symbol) AS name, i.tick_size, i.tick_value, i.min_lot, i.max_lot, i.lot_step, i.specification';
type SpecRow = { instrument_id: string; broker: Broker; symbol: string; name: string; tick_size: string; tick_value: string; min_lot: string; max_lot: string | null; lot_step: string; specification: { swap?: SwapTerms } };
const toSpec = (r: SpecRow): Spec => ({
  instrumentId: r.instrument_id, broker: r.broker, symbol: r.symbol, swap: r.specification.swap ?? null,
  contract: { tickSize: Number(r.tick_size), tickValue: Number(r.tick_value), minLot: Number(r.min_lot), maxLot: r.max_lot === null ? null : Number(r.max_lot), lotStep: Number(r.lot_step) },
});

const CHECK_EVERY_MS = 5000;
const FIGURES_EVERY_MS = 1000;
/** Once these are true for a signal to enter, they stay true: the setup is over. */
const OVER = ['invalid', 'target'];

/**
 * Simulated trading on live Exness prices, or on estimates of them (estimate.ts). Runs only when prices arrive, in the order they happened. Everything it
 * knows is in the database, and a delivery is stored in one transaction together with how far it got, so a restart
 * at any moment neither repeats nor skips a price move.
 */
export class PaperEngine {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly tried = new Map<string, { version: number; at: number; said: string }>();
  private figuresAt = 0;

  constructor(
    private readonly db: Db, private readonly bus: Bus, private readonly signals: SignalEngine, private readonly risk: RiskEngine,
    /** Candles for a conditional plan, or null while they are not loaded. */
    private readonly candles: (broker: Broker, symbol: string, length: CandleLength) => Candle[] | null,
    private readonly demo: DemoEngine,
  ) {}

  /** Deliveries are handled one after another. */
  feed(f: Feed): Promise<void> {
    const run = this.queue.then(() => this.handle(f));
    this.queue = run.catch(() => {});
    return run;
  }

  private async handle(f: Feed): Promise<void> {
    const logs: AuditInput[] = [];
    const out = await transaction(this.db, async (tx) => {
      const busy = (await tx.query("SELECT EXISTS (SELECT 1 FROM positions WHERE environment='PAPER' AND closed_at IS NULL) OR EXISTS (SELECT 1 FROM orders WHERE environment='PAPER' AND status='PENDING') OR EXISTS (SELECT 1 FROM trade_actions WHERE status='WAITING') AS busy")).rows[0].busy as boolean;
      if (busy) await lockSignals(tx);
      const held = busy ? await this.held(tx) : new Set<string>();
      for (const q of f.quotes) {
        // While a trade is open the cursor moves only with the price moves that were really handled.
        await tx.query(`INSERT INTO quotes (instrument_id, bid, ask, open, at, cursor) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (instrument_id) DO UPDATE SET bid=$2, ask=$3, open=$4, at=$5, cursor = CASE WHEN $7 THEN quotes.cursor ELSE $6 END`, [q.instrumentId, q.bid, q.ask, q.open, q.at, q.t, held.has(q.instrumentId)]);
      }
      const changed = busy && await this.manage(tx, f, logs);
      const written = [];
      for (const l of logs) written.push(await writeAudit(tx, l));
      return { busy, changed, written };
    });
    for (const payload of out.written) this.bus.publish({ type: 'log', payload });
    if (out.changed) this.announce();
    if (f.behind) return;

    const now = new Date(), account = await paperAccount(this.db);
    if (!account || !f.quotes.length) return;
    if (out.changed || now.getTime() - this.figuresAt >= FIGURES_EVERY_MS) {
      this.figuresAt = now.getTime();
      const { account: a, positions } = await paperFigures(this.db);
      await this.risk.observe('PAPER', a.equity!, now);
      const demo = await this.demo.figures();
      if (out.busy || Object.keys(demo).length) this.bus.publish({ type: 'figures', payload: { account: a, positions: { ...positions, ...demo } } });
    }
    if (f.estimate?.enter !== false) await this.enter(now, f);
  }

  private announce(): void {
    this.bus.publish({ type: 'trades' });
    this.bus.publish({ type: 'signals' });
  }

  /** Instruments with an open trade or a waiting order. */
  async held(q: Queryable = this.db): Promise<Set<string>> {
    const { rows } = await q.query<{ id: string }>("SELECT instrument_id AS id FROM positions WHERE environment='PAPER' AND closed_at IS NULL UNION SELECT instrument_id FROM orders WHERE environment='PAPER' AND status='PENDING'");
    return new Set(rows.map((r) => r.id));
  }

  // ---- Open trades and waiting orders -----------------------------------

  private async manage(tx: Queryable, f: Feed, logs: AuditInput[]): Promise<boolean> {
    const settings = await getSettings(tx), account = await paperAccount(tx);
    if (!account) return false;
    const rules = (s: Spec): Rules => ({ contract: s.contract, slippagePct: account.costs.slippagePct, breakeven: settings.risk.breakevenDistances });
    const trades = await this.openTrades(tx);
    let changed = false;

    const max = settings.risk.maxLosingTrades;
    let losses = await lossesToday(tx, 'PAPER', new Date());
    const { controls: c } = settings, off = c.emergencyStop ? 'The emergency stop is active.' : c.dailyLockUntil ? 'New trading is locked after the daily loss limit.' : !c.newTradingEnabled ? 'New trading is off.' : losses >= max ? lossStop(losses) : null;
    const cancel = async (id: string, signalId: string, direction: string, name: string, why: string) => {
      await tx.query("UPDATE orders SET status='CANCELLED', error=$2, updated_at=now() WHERE id=$1", [id, why]);
      logs.push({ category: 'EXECUTION', event: 'PAPER_ORDER_CANCELLED', message: `Paper: waiting order to ${direction.toLowerCase()} ${name} cancelled. ${why}`, data: { orderId: id, signalId } });
      changed = true;
    };
    const waiting: Waiting[] = [];
    for (const r of (await tx.query(`SELECT o.*, o.targets::float8[] AS targets, ${SPEC}, s.version AS current_version, s.status AS signal_status FROM orders o JOIN instruments i ON i.id = o.instrument_id JOIN signals s ON s.id = o.signal_id WHERE o.environment='PAPER' AND o.status='PENDING' ORDER BY o.created_at`)).rows) {
      const why = off ?? (['PENDING', 'APPROVED'].includes(r.signal_status) && r.current_version === r.signal_version ? null : 'The signal changed or ended.');
      if (why) {
        await cancel(r.id, r.signal_id, r.direction, r.name, why);
      } else waiting.push({ ...toSpec(r), id: r.id, signalId: r.signal_id, name: r.name, direction: r.direction, type: r.type, price: Number(r.price), stop: Number(r.stop_loss), targets: r.targets, volume: Number(r.volume), riskCheckId: r.risk_check_id, version: r.signal_version });
    }

    /** After the last losing trade the day allows, waiting orders go too. */
    const count = async () => {
      const before = losses;
      losses = await lossesToday(tx, 'PAPER', new Date());
      if (losses < max || before >= max) return;
      logs.push({ level: 'WARN', category: 'RISK', event: 'LOSS_STOP', message: lossStop(losses), data: { losses } });
      for (const w of waiting.splice(0)) await cancel(w.id, w.signalId, w.direction, w.name, lossStop(losses));
    };

    const cursors = new Map((await tx.query<{ id: string; cursor: string }>('SELECT instrument_id AS id, cursor FROM quotes')).rows.map((r) => [r.id, Number(r.cursor)]));
    for (const x of [...f.ticks].sort((a, b) => a.t - b.t)) {
      if (x.t <= (cursors.get(x.instrumentId) ?? Infinity)) continue; // Handled before.
      cursors.set(x.instrumentId, x.t);
      // Shown in UTC, and never in the future because of two clocks that differ a little.
      const tick: Tick = { t: Math.min(x.t - f.clock, Date.now()), bid: x.bid, ask: x.ask }, at = new Date(tick.t);
      for (const o of trades.filter((t) => t.instrumentId === x.instrumentId && t.trade.open > 0 && tick.t > t.since)) {
        if (tick.t >= o.night) await this.night(tx, o, tick, account, logs);
        for (const e of step(o.trade, tick, rules(o))) { await this.change(tx, o, e, at, account, logs); changed = true; }
      }
      if (trades.some((t) => t.trade.open === 0)) {
        trades.splice(0, trades.length, ...trades.filter((t) => t.trade.open > 0));
        await count();
      }
      for (const w of waiting.filter((w) => w.instrumentId === x.instrumentId)) {
        const price = fillWaiting(w, tick, rules(w));
        if (price === null) continue;
        waiting.splice(waiting.indexOf(w), 1);
        changed = true;
        const { account: a, usedMargin } = await paperFigures(tx);
        if (((price / w.contract.tickSize) * w.contract.tickValue * w.volume) / account.leverage > a.equity! - usedMargin) {
          await tx.query("UPDATE orders SET status='REJECTED', error='There is not enough free margin.', updated_at=now() WHERE id=$1", [w.id]);
          logs.push({ level: 'WARN', category: 'EXECUTION', event: 'PAPER_ORDER_REJECTED', message: `Paper: ${w.name} order rejected. There is not enough free margin.`, data: { orderId: w.id, signalId: w.signalId } });
          continue;
        }
        await tx.query("UPDATE orders SET status='FILLED', updated_at=now() WHERE id=$1", [w.id]);
        // Missed price moves are for the simulation only. A real order needs the price of this moment.
        const q = f.quotes.find((y) => y.instrumentId === w.instrumentId), current = !f.behind && !!q && Date.now() - tick.t < 10_000;
        trades.push(await this.open(tx, w, w.id, price, at, account, logs, current ? q : null));
      }
    }
    for (const [id, cursor] of cursors) if (f.ticks.some((t) => t.instrumentId === id)) await tx.query('UPDATE quotes SET cursor=$2 WHERE instrument_id=$1', [id, cursor]);

    if (f.behind) return changed;
    const quotes = new Map(f.quotes.map((q) => [q.instrumentId, q]));
    for (const r of (await tx.query<{ id: string; signal_id: string; action: Action }>("SELECT id, signal_id, action FROM trade_actions WHERE status='WAITING' ORDER BY seq")).rows) {
      const o = trades.find((t) => t.signalId === r.signal_id && t.trade.open > 0), q = o && quotes.get(o.instrumentId);
      if (o && !q?.open) continue; // Waits until the market is open and its price is known.
      const done = o ? carryOut(o.trade, r.action, { t: Date.now(), bid: q!.bid, ask: q!.ask }, rules(o)) : { refused: 'The trade is already closed.' };
      if ('effect' in done) await this.change(tx, o!, done.effect, new Date(), account, logs);
      else logs.push({ level: 'WARN', category: 'EXECUTION', event: 'PAPER_ACTION_REFUSED', message: `Paper: an instruction${o ? ` for ${o.trade.instrument}` : ''} was not carried out. ${done.refused}`, data: { signalId: r.signal_id, action: r.action } });
      await tx.query('UPDATE trade_actions SET status=$2, result=$3, handled_at=now() WHERE id=$1', [r.id, 'effect' in done ? 'DONE' : 'REFUSED', 'effect' in done ? null : done.refused]);
      changed = true;
    }

    // With nothing left, a broker closes everything.
    if (trades.some((t) => t.trade.open > 0) && (await paperFigures(tx)).account.equity! <= 0) {
      for (const o of trades.filter((t) => t.trade.open > 0)) {
        const q = quotes.get(o.instrumentId);
        if (!q?.open) continue;
        await this.change(tx, o, { type: 'CLOSE', volume: o.trade.open, price: closeAtMarket(o.trade.direction, { t: 0, bid: q.bid, ask: q.ask }, rules(o)), reason: 'MARGIN' }, new Date(), account, logs);
        changed = true;
      }
    }
    if (trades.some((t) => t.trade.open === 0)) await count();
    return changed;
  }

  private async openTrades(tx: Queryable): Promise<Open[]> {
    const { rows } = await tx.query(`SELECT p.*, p.take_profit::float8[] AS targets, ${SPEC} FROM positions p JOIN instruments i ON i.id = p.instrument_id WHERE p.environment='PAPER' AND p.closed_at IS NULL ORDER BY p.opened_at`);
    return rows.map((r) => ({
      ...toSpec(r), id: r.id, signalId: r.signal_id, orderId: r.order_id, swap_: Number(r.swap), night: (r.swap_at ?? new Date(nextNight(r.opened_at.getTime()))).getTime(), since: r.opened_at.getTime(),
      trade: { instrument: r.name, direction: r.direction, entry: Number(r.entry_price), stop: Number(r.stop_loss), targets: nearestFirst(r.targets, r.direction), open: Number(r.volume_open) },
    }));
  }

  private async open(tx: Queryable, o: Omit<Waiting, 'id' | 'type' | 'price' | 'riskCheckId'> & { close?: number }, orderId: string, price: number, at: Date, account: PaperAccount, logs: AuditInput[], quote: Feed['quotes'][number] | null): Promise<Open> {
    // A real order needs Exness's own price.
    if (o.broker === 'EXNESS') await this.demo.follow(tx, { ...o, quote: quote && { bid: quote.bid, ask: quote.ask, at: quote.at, open: quote.open } }, logs);
    const night = nextNight(at.getTime()), commission = -money((account.costs.commissionPerLot / 2) * o.volume);
    const { rows: [p] } = await tx.query<{ id: string }>(
      `INSERT INTO positions (environment, order_id, signal_id, instrument_id, direction, volume_opened, volume_open, entry_price, stop_loss, take_profit, realized_pnl, opened_at, paper_account_id, swap_at)
       VALUES ('PAPER',$1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [orderId, o.signalId, o.instrumentId, o.direction, o.volume, price, o.stop, o.targets, commission, at, account.id, new Date(night)]);
    await tx.query("INSERT INTO deals (position_id, order_id, kind, reason, volume, price, commission, executed_at) VALUES ($1,$2,'OPEN','SIGNAL',$3,$4,$5,$6)", [p!.id, orderId, o.volume, price, commission, at]);
    await this.signals.settle(tx, o.signalId, 'EXECUTED', 'paper_opened');
    logs.push({ category: 'EXECUTION', event: 'PAPER_OPENED', message: `Paper: ${o.direction === 'BUY' ? 'bought' : 'sold'} ${o.volume} lots of ${o.name} at ${price}, stop ${o.stop}`, data: { positionId: p!.id, signalId: o.signalId } });
    return { instrumentId: o.instrumentId, broker: o.broker, symbol: o.symbol, contract: o.contract, swap: o.swap, id: p!.id, signalId: o.signalId, orderId, swap_: 0, night, since: at.getTime(),
      trade: { instrument: o.name, direction: o.direction, entry: price, stop: o.stop, targets: nearestFirst(o.targets, o.direction), open: o.volume } };
  }

  private async change(tx: Queryable, o: Open, e: Effect, at: Date, account: PaperAccount, logs: AuditInput[]): Promise<void> {
    const before = o.trade, name = `${before.direction.toLowerCase()} ${before.instrument}`, data = { positionId: o.id, signalId: o.signalId };
    o.trade = apply(before, e);
    if (e.type === 'STOP') {
      await tx.query('UPDATE positions SET stop_loss=$2 WHERE id=$1', [o.id, e.stop]);
      logs.push({ category: 'EXECUTION', event: 'PAPER_STOP_MOVED', message: `Paper: stop of ${name} moved from ${before.stop} to ${e.stop}${e.reason === 'BREAKEVEN' ? ', your breakeven rule' : ''}`, data });
      return;
    }
    if (e.type === 'TARGETS') {
      await tx.query('UPDATE positions SET take_profit=$2 WHERE id=$1', [o.id, e.targets]);
      logs.push({ category: 'EXECUTION', event: 'PAPER_TARGETS_CHANGED', message: `Paper: targets of ${name} are now ${e.targets.join(', ')}`, data });
      return;
    }
    const last = o.trade.open === 0;
    const pnl = profit(before, e.price, e.volume, o.contract), commission = -money((account.costs.commissionPerLot / 2) * e.volume), swap = o.swap_;
    o.swap_ = 0;
    await tx.query(`INSERT INTO deals (position_id, order_id, kind, reason, volume, price, commission, swap, pnl, executed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [o.id, o.orderId, last ? 'CLOSE' : 'PARTIAL_CLOSE', e.reason, e.volume, e.price, commission, swap, pnl, at]);
    const { rows: [p] } = await tx.query<{ net: number }>(`UPDATE positions SET volume_open=$2, realized_pnl=realized_pnl+$3, swap=0, take_profit=$4, closed_at=$5 WHERE id=$1 RETURNING realized_pnl::float8 AS net`,
      [o.id, o.trade.open, tidy(pnl + commission + swap), o.trade.targets, last ? at : null]);
    const why = { STOP: 'stop loss', BREAKEVEN: 'stop at breakeven or better', TARGET: 'target', MESSAGE: 'message from the channel', OWNER: 'you closed it', MARGIN: 'the paper account ran out of money' }[e.reason];
    logs.push({ category: 'EXECUTION', event: last ? 'PAPER_CLOSED' : 'PAPER_PARTLY_CLOSED', level: e.reason === 'MARGIN' ? 'ERROR' : 'INFO', data,
      message: last ? `Paper: ${name} closed at ${e.price}, ${why}. Result ${p!.net.toFixed(2)} ${account.currency}` : `Paper: closed ${e.volume} lots of ${name} at ${e.price}, ${why}. ${o.trade.open} lots stay open` });
    if (last && o.signalId) await this.signals.settle(tx, o.signalId, 'CLOSED', 'paper_closed');
  }

  /** Charges every night that has passed, triple on the broker's day for it. */
  private async night(tx: Queryable, o: Open, q: Tick, account: PaperAccount, logs: AuditInput[]): Promise<void> {
    while (q.t >= o.night) {
      const nights = account.costs.chargeSwap ? nightsCharged(o.night, o.swap?.triple ?? 3) : 0;
      const one = nights && (o.swap ? swapPerNight(o.swap, o.trade.direction, o.trade.open, o.trade.entry, o.contract) : null);
      if (one === null) logs.push({ level: 'WARN', category: 'EXECUTION', event: 'PAPER_SWAP_UNKNOWN', message: `Paper: the overnight cost of ${o.trade.instrument} is not known, so this result leaves it out`, data: { positionId: o.id } });
      o.swap_ = tidy(o.swap_ + (one ?? 0) * nights);
      o.night = nextNight(o.night);
    }
    await tx.query('UPDATE positions SET swap=$2, swap_at=$3 WHERE id=$1', [o.id, o.swap_, new Date(o.night)]);
  }

  // ---- New trades -------------------------------------------------------

  /** Test messages are never traded. Everything else that is clear or approved is tried until it fits, expires or is over. */
  private async enter(now: Date, f: Feed): Promise<void> {
    const { mode, controls: c } = await getSettings(this.db);
    if (mode !== 'DEMO_AUTO' || !c.newTradingEnabled || c.emergencyStop || c.dailyLockUntil) return;
    const list = await findSignals(this.db, `s.status IN ('PENDING','APPROVED') AND s.source <> 'REPLAY' AND s.expires_at > now()
      AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.signal_id = s.id AND o.environment = 'PAPER' AND o.status NOT IN ('REJECTED','CANCELLED')) ORDER BY s.signalled_at, s.id`, []);
    const leader = list.some((s) => s.source === 'TELEGRAM') ? await leadingStream(this.db) : null;
    for (const id of this.tried.keys()) if (!list.some((s) => s.id === id)) this.tried.delete(id);
    for (const s of list) {
      const last = this.tried.get(s.id);
      if (last && last.version === s.version && now.getTime() - last.at < CHECK_EVERY_MS) continue;
      let said: string;
      try {
        said = leader && s.source === 'TELEGRAM' ? `${leader} is live, so the stream decides and not Telegram.` : await this.tryOne(s, now, f);
      } catch (e) {
        // One signal that fails must not stop the others, nor the care for open trades.
        console.error('[paper]', e);
        said = 'It could not be checked because of an internal error. See the output of the agent.';
      }
      this.tried.set(s.id, { version: s.version, at: now.getTime(), said });
      if (said && said !== last?.said) await audit(this.db, this.bus, { category: 'EXECUTION', event: 'PAPER_WAITS', message: `Paper: ${s.direction!.toLowerCase()} ${s.instrument} waits. ${said}`, data: { signalId: s.id } });
    }
  }

  /** Returns why the signal has to wait, or nothing. */
  private async tryOne(s: Signal, now: Date, f: Feed): Promise<string> {
    const broker: Broker = f.estimate ? 'ESTIMATE' : 'EXNESS', i = await instrumentFor(this.db, s.instrument!, broker);
    if (!i) return f.estimate ? `Without your PC only gold and Bitcoin can be paper traded, not ${s.instrument}.` : `Your Exness account does not offer ${s.instrument}.`;
    const q = f.quotes.find((x) => x.instrumentId === i.instrumentId);
    if (!q) return f.estimate ? `Compare the price of ${s.instrument} with your Exness app first, in Settings.` : ''; // The price arrives with the next delivery.
    if (q.hold) return q.hold;
    const retest = s.retest && s.entryType !== 'MARKET';
    let close: number | undefined;
    if (retest) {
      const length = candleLength(s.timeframe), candles = this.candles(broker, i.symbol, length);
      if (!candles) return '';
      if (s.closeOnly) {
        close = breakClose(candles, s, Date.parse(s.signalledAt), length) ?? undefined;
        if (close === undefined) return `A ${length} candle has to close ${s.direction === 'BUY' ? 'above' : 'below'} the entry.`;
      } else if (!closedBeyond(candles, s, Date.parse(s.signalledAt), length)) return s.entryType === 'LIMIT' ? `The price has to reach the area, then a ${length} candle has to close ${s.direction === 'BUY' ? 'above' : 'below'} it.` : `No ${length} candle has closed ${s.direction === 'BUY' ? 'above' : 'below'} the entry yet.`;
    }
    const logs: AuditInput[] = [];
    const out = await transaction(this.db, async (tx) => {
      await lockSignals(tx);
      const fresh: StoredSignal | undefined = (await findSignals(tx, 's.id = $1', [s.id]))[0];
      if (!fresh || fresh.version !== s.version) return { said: '', written: [] }; // Changed meanwhile: looked at again next time.
      const account = (await paperAccount(tx))!, figures = await paperFigures(tx);
      const tick: Tick = { t: Math.min(q.t - f.clock, now.getTime()), bid: q.bid, ask: q.ask };
      const rules: Rules = { contract: i.contract, slippagePct: account.costs.slippagePct, breakeven: {} };
      const check = await this.risk.check(tx, {
        environment: 'PAPER', signalId: s.id, instrumentId: i.instrumentId, now, ...(close !== undefined ? { entryType: 'MARKET' as const, close } : retest && { entryType: 'LIMIT' as const }),
        account: { equity: figures.account.equity!, freeMargin: figures.account.freeMargin!, currency: account.currency, leverage: account.leverage },
        // Entry and exit can each slip.
        quote: { source: broker, bid: tick.bid, ask: tick.ask, at: q.at, open: q.open }, costs: { commissionPerLot: account.costs.commissionPerLot, slippage: tidy(slippage(tick, rules) * 2) },
      });
      let said = '';
      if (check.outcome === 'ASK') {
        // Shown before the live price was known, these questions had no answer. Approving the signal answers them.
        const code: Record<string, string> = { stop_rule: 'stop_no_rule', reward: 'target_close' };
        await this.signals.settle(tx, s.id, 'NEEDS_APPROVAL', 'paper_asks', check.checks.filter((c) => c.result === 'ask').map((c) => ({ level: 'CONFIRM', code: code[c.id]!, message: c.message })));
        logs.push({ level: 'WARN', category: 'EXECUTION', event: 'PAPER_ASKS', message: `Paper: ${s.direction!.toLowerCase()} ${s.instrument} needs your approval first`, data: { signalId: s.id } });
      } else if (check.outcome === 'BLOCK') {
        const no = check.checks.filter((c) => c.result === 'no');
        said = no.map((c) => c.message).join(' ');
        if (no.some((c) => OVER.includes(c.id))) {
          const reason = no.find((c) => OVER.includes(c.id))!.message;
          await this.signals.settle(tx, s.id, 'EXPIRED', 'paper_over', [{ level: 'REJECT', code: 'too_late', message: reason }]);
          logs.push({ level: 'WARN', category: 'EXECUTION', event: 'PAPER_TOO_LATE', message: `Paper: ${s.direction!.toLowerCase()} ${s.instrument} not traded. ${reason}`, data: { signalId: s.id } });
          said = '';
        }
      } else {
        const type = close !== undefined ? 'MARKET' : retest ? 'LIMIT' : s.entryType!, n = (await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE signal_id = $1 AND environment = 'PAPER'", [s.id])).rows[0]!.n;
        const o = { ...i, signalId: s.id, version: s.version, name: s.instrument!, direction: s.direction!, volume: check.volume!, stop: check.stop!, targets: nearestFirst(s.takeProfit, s.direction!), ...(close !== undefined && { close }) };
        const { rows: [order] } = await tx.query<{ id: string }>(
          `INSERT INTO orders (execution_key, environment, signal_id, signal_version, risk_check_id, instrument_id, direction, type, volume, price, stop_loss, take_profit, targets, status, paper_account_id)
           VALUES ($1,'PAPER',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [`paper:${s.id}:${n}`, s.id, s.version, check.id, i.instrumentId, o.direction, type, o.volume, check.entry, o.stop, o.targets[0], o.targets, type === 'MARKET' ? 'FILLED' : 'PENDING', account.id]);
        if (type === 'MARKET') await this.open(tx, o, order!.id, openAtMarket(o.direction, tick, rules), new Date(tick.t), account, logs, q);
        else logs.push({ category: 'EXECUTION', event: 'PAPER_ORDER_PLACED', message: `Paper: waiting order to ${o.direction.toLowerCase()} ${o.volume} lots of ${o.name} at ${check.entry}, stop ${o.stop}${retest ? '. A candle closed beyond the entry, now the price must come back to it' : ''}`, data: { orderId: order!.id, signalId: s.id } });
      }
      const written = [];
      for (const l of logs) written.push(await writeAudit(tx, l));
      return { said, written };
    });
    for (const payload of out.written) this.bus.publish({ type: 'log', payload });
    if (out.written.length) this.announce();
    return out.said;
  }

  // ---- The owner --------------------------------------------------------

  /** Made with the demo account's own figures the first time prices arrive, so paper sizes match the demo account's. */
  async ensureAccount(a: { currency: string; leverage: number; balance: number }): Promise<void> {
    const { rowCount } = await this.db.query('INSERT INTO paper_accounts (currency, start_balance, leverage) SELECT $1,$2,$3 WHERE NOT EXISTS (SELECT 1 FROM paper_accounts WHERE ended_at IS NULL) ON CONFLICT DO NOTHING', [a.currency, a.balance > 0 ? a.balance : 10_000, a.leverage]);
    if (!rowCount) return;
    await audit(this.db, this.bus, { category: 'EXECUTION', event: 'PAPER_ACCOUNT_STARTED', message: `Paper account started with ${(a.balance > 0 ? a.balance : 10_000).toFixed(2)} ${a.currency}` });
    this.announce();
  }

  async restart(balance: number, actorId: string): Promise<void> {
    const entry = await transaction(this.db, async (tx) => {
      await lockSignals(tx);
      const old = await paperAccount(tx);
      if (!old) throw new HttpError(409, 'The paper account starts when Exness prices arrive for the first time.');
      if ((await this.held(tx)).size) throw new HttpError(409, 'Close the open paper trades and waiting orders first.');
      if ((await getSettings(tx)).controls.dailyLockUntil) throw new HttpError(409, 'New trading is locked after the daily loss limit. Start again after the lock ends.');
      await tx.query('UPDATE paper_accounts SET ended_at = now() WHERE id = $1', [old.id]);
      await tx.query('INSERT INTO paper_accounts (currency, start_balance, leverage, commission_per_lot, slippage_pct, charge_swap) VALUES ($1,$2,$3,$4,$5,$6)',
        [old.currency, balance, old.leverage, old.costs.commissionPerLot, old.costs.slippagePct, old.costs.chargeSwap]);
      return writeAudit(tx, { level: 'WARN', category: 'EXECUTION', event: 'PAPER_ACCOUNT_STARTED', message: `Paper account started again with ${balance.toFixed(2)} ${old.currency}. Earlier trades are kept but not counted`, actorId });
    });
    this.bus.publish({ type: 'log', payload: entry });
    this.announce();
  }

  async setCosts(c: PaperCosts, actorId: string): Promise<void> {
    const { rowCount } = await this.db.query('UPDATE paper_accounts SET commission_per_lot=$1, slippage_pct=$2, charge_swap=$3 WHERE ended_at IS NULL', [c.commissionPerLot, c.slippagePct, c.chargeSwap]);
    if (!rowCount) throw new HttpError(409, 'The paper account starts when Exness prices arrive for the first time.');
    await audit(this.db, this.bus, { category: 'SETTINGS', event: 'PAPER_COSTS_CHANGED', message: 'Costs of paper trades changed', actorId, data: { ...c } });
    this.announce();
  }

  /** Closed at the next price, like any other instruction. */
  async close(positionId: string, actorId: string): Promise<void> {
    const p = (await this.db.query<{ signal_id: string | null }>("SELECT signal_id FROM positions WHERE id = $1 AND environment = 'PAPER' AND closed_at IS NULL", [positionId])).rows[0];
    if (!p?.signal_id) throw new HttpError(409, 'This trade is no longer open.');
    const { rowCount } = await this.db.query(`INSERT INTO trade_actions (signal_id, action, actor_id) SELECT $1, '{"type":"CLOSE","reason":"OWNER"}', $2 WHERE NOT EXISTS (SELECT 1 FROM trade_actions WHERE signal_id = $1 AND status = 'WAITING' AND action->>'type' = 'CLOSE')`, [p.signal_id, actorId]);
    if (rowCount) await audit(this.db, this.bus, { category: 'EXECUTION', event: 'PAPER_CLOSE_REQUESTED', message: 'Paper trade: close requested', actorId, data: { positionId } });
    this.announce();
  }

  async cancelOrder(orderId: string, actorId: string): Promise<void> {
    const o = (await this.db.query<{ signal_id: string }>("SELECT signal_id FROM orders WHERE id = $1 AND environment = 'PAPER' AND status = 'PENDING'", [orderId])).rows[0];
    if (!o) throw new HttpError(409, 'This order is no longer waiting.');
    await this.signals.withdraw(o.signal_id, actorId);
  }

  async accountCurrency(): Promise<string | null> { return (await paperAccount(this.db))?.currency ?? null; }
}

/** The Exness instrument for an everyday name. The exact symbol wins over one with a suffix. */
export async function instrumentFor(q: Queryable, name: string, broker: Broker = 'EXNESS'): Promise<Spec | null> {
  const r = (await q.query<SpecRow>(`SELECT ${SPEC} FROM instruments i WHERE i.broker = $2 AND (i.name = $1 OR i.symbol = $1) AND i.tradable ORDER BY i.symbol = $1 DESC, length(i.symbol), i.symbol LIMIT 1`, [name, broker])).rows[0];
  return r ? toSpec(r) : null;
}
