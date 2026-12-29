import { tidy, type Candle, type ExtractedEvent, type PaperCosts, type Replay, type ReplayResult, type RiskConfig, type SignalLevels } from '@agent/shared';
import type { Bus } from '../bus.js';
import type { Db } from '../db/index.js';
import { HttpError } from '../errors.js';
import { breakClose, CANDLE_MS, candleLength, retestLevel, type CandleLength } from '../exness/candles.js';
import { checkTrade, type Contract } from '../risk/gate.js';
import { getSettings } from '../settings.js';
import { findSignals, levelsOf } from '../signals/store.js';
import { instrumentFor } from './engine.js';
import { actionsOf, apply, carryOut, closeAtMarket, fillWaiting, money, nearestFirst, nextNight, nightsCharged, openAtMarket, profit, slippage, step, swapPerNight, type Effect, type Rules, type SwapTerms, type Tick, type Trade } from './sim.js';
import { paperAccount, paperFigures } from './store.js';

/** One minute: start, open, high, low, close, spread. Bid prices, as MetaTrader keeps them. */
export type Bar = [number, number, number, number, number, number];

export interface ReplayInput {
  levels: SignalLevels;
  /** Wait for a candle of this length to close beyond the entry first. */
  retest: CandleLength | null;
  /** Enter at that close, without the return. */
  closeOnly?: boolean;
  from: number;
  /** Later messages about this trade. */
  updates: { t: number; event: ExtractedEvent }[];
  risk: RiskConfig; costs: PaperCosts; contract: Contract; swap: SwapTerms | null;
  account: { balance: number; currency: string; leverage: number };
}

/**
 * The live rules on past prices. Inside a minute only the highest and lowest price are known, not their order,
 * so the worse order is assumed. Questions the agent would have asked count as approved.
 */
export function replay(i: ReplayInput, bars: Bar[]): ReplayResult {
  const { risk, costs, contract } = i, s: SignalLevels = { ...i.levels }, buy = s.direction === 'BUY';
  const steps: ReplayResult['steps'] = [], say = (t: number, text: string) => steps.push({ at: new Date(t).toISOString(), text });
  const rules: Rules = { contract, slippagePct: costs.slippagePct, breakeven: risk.breakevenDistances };
  const waitsForEver = s.entryType === 'LIMIT' || s.entryType === 'STOP', expires = i.from + (waitsForEver ? risk.pendingSignalHours * 3_600_000 : risk.marketSignalMinutes * 60_000);
  const updates = [...i.updates].sort((a, b) => a.t - b.t);
  let order: { direction: 'BUY' | 'SELL'; type: 'LIMIT' | 'STOP'; price: number; stop: number; volume: number } | null = null;
  let trade: Trade | null = null, volume: number | null = null, net = 0, night = 0, armed = !i.retest, reached = s.entryType !== 'LIMIT', close: { at: number; price: number } | null = null, blocked = '';
  let built: Candle[] = [], broke: number | null = null;
  const done = (outcome: ReplayResult['outcome'], open = false): ReplayResult => ({ outcome, steps, volume, net: outcome === 'TRADED' ? money(net) : null, open });

  const enter = (t: number, price: number, stop: number, size: number) => {
    trade = { instrument: s.instrument!, direction: s.direction!, entry: price, stop, targets: nearestFirst(s.takeProfit, s.direction!), open: size };
    volume = size; night = nextNight(t); order = null;
    net -= money((costs.commissionPerLot / 2) * size);
    say(t, `${buy ? 'Bought' : 'Sold'} ${size} lots at ${price}, stop ${stop}`);
  };
  const act = (t: number, e: Effect) => {
    const before = trade!;
    trade = apply(before, e);
    if (e.type === 'STOP') say(t, `Stop moved to ${e.stop}${e.reason === 'BREAKEVEN' ? ', your breakeven rule' : ''}`);
    else if (e.type === 'TARGETS') say(t, `Targets changed to ${e.targets.join(', ')}`);
    else {
      const part = profit(before, e.price, e.volume, contract) - money((costs.commissionPerLot / 2) * e.volume);
      net += part;
      say(t, `Closed ${e.volume} lots at ${e.price}, ${{ STOP: 'stop loss', BREAKEVEN: 'stop at breakeven or better', TARGET: 'target', MESSAGE: 'message from the channel', OWNER: '', MARGIN: '' }[e.reason]}: ${part.toFixed(2)} ${i.account.currency}`);
    }
  };

  for (const [t, o, h, l, c, spread] of bars) {
    const at = (bid: number, smooth = true): Tick => ({ t, bid, ask: tidy(bid + spread), smooth }), start = at(o, false);
    if (i.retest && i.closeOnly) {
      const at = Math.floor(t / CANDLE_MS[i.retest]) * CANDLE_MS[i.retest], last = built.at(-1);
      if (last?.[0] === at) built[built.length - 1] = [at, last[1], Math.max(last[2], h), Math.min(last[3], l), c, 0];
      else {
        built = [...built, [at, o, h, l, c, 0] as Candle].slice(-3);
        broke = breakClose(built, s, i.from, i.retest);
        armed = broke !== null;
        if (armed && !trade) say(t, `A ${i.retest} candle closed ${buy ? 'above' : 'below'} ${retestLevel(s)}, at ${broke}`);
      }
    } else if (i.retest && !armed) {
      const bucket = Math.floor(t / CANDLE_MS[i.retest]) * CANDLE_MS[i.retest], level = retestLevel(s);
      if (reached && close && close.at !== bucket && level !== null && (buy ? close.price > level : close.price < level)) { armed = true; say(t, `A ${i.retest} candle closed ${buy ? 'above' : 'below'} ${level}`); }
      if (level !== null) reached ||= buy ? l <= level : h >= level;
      close = { at: bucket, price: c };
    }
    while (updates[0] && updates[0].t <= t) {
      const { event: e } = updates.shift()!;
      if (trade) {
        for (const a of actionsOf(e)) { if (!trade || (trade as Trade).open === 0) break; const r = carryOut(trade, a, start, rules); if ('effect' in r) act(t, r.effect); else say(t, `An update was not carried out. ${r.refused}`); }
      } else if (e.event_type === 'CANCEL_SIGNAL' || e.event_type === 'CLOSE_TRADE') { say(t, 'Cancelled by the channel'); return done('NOT_FILLED'); }
      else {
        if (e.entry) Object.assign(s, { entryMin: e.entry.min, entryMax: e.entry.max });
        if (e.stop_loss !== null) s.stopLoss = e.stop_loss;
        if (e.take_profit.length) s.takeProfit = e.take_profit;
        order = null;
      }
    }
    if (!trade && !order) {
      if (t >= expires) { say(t, blocked ? `Expired. ${blocked}` : 'Expired without an entry'); return done(blocked ? 'BLOCKED' : 'NOT_FILLED'); }
      if (armed) {
        const now = new Date(t), entryType = i.retest && s.entryType !== 'MARKET' ? (i.closeOnly ? 'MARKET' : 'LIMIT') : s.entryType;
        const d = checkTrade({
          signal: { ...s, entryType, ...(broke !== null && { entryMin: broke, entryMax: broke }), status: 'APPROVED', expiresAt: new Date(expires), reasons: ['stop_no_rule', 'target_close'] }, controls: { monitoringEnabled: true, newTradingEnabled: true, emergencyStop: false, dailyLockUntil: null },
          risk, contract, account: { equity: i.account.balance, freeMargin: i.account.balance, currency: i.account.currency, leverage: i.account.leverage }, quote: { source: 'EXNESS', bid: start.bid, ask: start.ask, at: now, open: true },
          costs: { commissionPerLot: costs.commissionPerLot, slippage: tidy(slippage(start, rules) * 2) }, day: { startEquity: i.account.balance, realized: 0 }, open: [], used: false, now,
        });
        if (d.outcome === 'PASS') {
          if (entryType === 'MARKET') enter(t, openAtMarket(s.direction!, start, rules), d.stop!, d.volume!);
          else { order = { direction: s.direction!, type: entryType as 'LIMIT' | 'STOP', price: d.entry!, stop: d.stop!, volume: d.volume! }; blocked = ''; say(t, `Waiting order at ${d.entry}, stop ${d.stop}`); }
        } else {
          const no = d.checks.filter((x) => x.result === 'no'), message = no.map((x) => x.message).join(' ');
          if (no.some((x) => ['invalid', 'target', 'complete', 'blocked', 'stop', 'size'].includes(x.id))) { say(t, `Not traded. ${message}`); return done('BLOCKED'); }
          if (message !== blocked) say(t, `Waits. ${message}`);
          blocked = message;
        }
      }
    }
    if (order && t >= expires) { say(t, 'The waiting order expired'); return done('NOT_FILLED'); }
    for (const q of [start, at(buy ? l : h), at(buy ? h : l), at(c)]) {
      if (order) { const o: NonNullable<typeof order> = order, price = fillWaiting(o, q, rules); if (price !== null) enter(t, price, o.stop, o.volume); }
      if (!trade) continue;
      while (q.t >= night) { const w: Trade = trade, n = costs.chargeSwap ? nightsCharged(night, i.swap?.triple ?? 3) : 0; net += n && i.swap ? (swapPerNight(i.swap, w.direction, w.open, w.entry, contract) ?? 0) * n : 0; night = nextNight(night); }
      for (const e of step(trade, q, rules)) act(t, e);
      if ((trade as Trade).open === 0) return done('TRADED');
    }
  }
  const last = bars.at(-1);
  if (trade && last) {
    const w: Trade = trade, q: Tick = { t: last[0], bid: last[4], ask: tidy(last[4] + last[5]) };
    net += profit(w, closeAtMarket(w.direction, q, rules), w.open, contract) - money((costs.commissionPerLot / 2) * w.open);
    say(last[0], `Still open with ${w.open} lots where the prices end`);
    return done('TRADED', true);
  }
  if (last) say(last[0], order ? 'The order was still waiting where the prices end' : blocked || 'No entry until the prices end');
  return done(blocked ? 'BLOCKED' : 'NOT_FILLED');
}

const DAY = 86_400_000, DAYS = 7;
interface Running { id: string; symbol: string; from: number; next: number; to: number; bars: Bar[] }

/** Fetches a week of minute prices through the price link, a day at a time, and stores the result. */
export class Replays {
  private running: Running | null = null;
  constructor(private readonly db: Db, private readonly bus: Bus) {}

  async create(signalId: string, at: Date | null, actorId: string): Promise<void> {
    const s = (await findSignals(this.db, 's.id = $1', [signalId]))[0];
    if (!s) throw new HttpError(404, 'This signal does not exist.');
    const from = at ?? new Date(s.signalledAt);
    if (from.getTime() > Date.now() - 5 * 60_000) throw new HttpError(422, 'Choose a time at least 5 minutes ago, so there are prices to replay.');
    if (!s.instrument || !s.direction) throw new HttpError(422, 'The instrument or direction of this signal is not clear, so it cannot be replayed.');
    if (!(await paperAccount(this.db))) throw new HttpError(409, 'Connect the Exness prices first.');
    if (!(await instrumentFor(this.db, s.instrument))) throw new HttpError(422, `Your Exness account does not offer ${s.instrument}.`);
    if ((await this.db.query("SELECT 1 FROM replays WHERE status = 'WAITING'")).rowCount! >= 20) throw new HttpError(429, 'Wait until the running replays are finished.');
    await this.db.query('INSERT INTO replays (signal_id, from_at, requested_by) VALUES ($1,$2,$3)', [signalId, from, actorId]);
    this.bus.publish({ type: 'trades' });
  }

  async list(): Promise<Replay[]> {
    const { rows } = await this.db.query<Replay>(`SELECT r.id, r.signal_id AS "signalId", s.instrument, s.direction, r.from_at AS "from", r.status, r.result, r.error, (SELECT currency FROM paper_accounts WHERE ended_at IS NULL) AS currency
      FROM replays r JOIN signals s ON s.id = r.signal_id ORDER BY r.requested_at DESC LIMIT 20`);
    return rows;
  }

  /** The prices needed next, by the broker's clock. */
  async next(clock: number): Promise<{ id: string; symbol: string; from: number; to: number } | null> {
    if (!this.running) {
      const r = (await this.db.query<{ id: string; from_at: Date; instrument: string }>("SELECT r.id, r.from_at, s.instrument FROM replays r JOIN signals s ON s.id = r.signal_id WHERE r.status = 'WAITING' ORDER BY r.requested_at LIMIT 1")).rows[0];
      if (!r) return null;
      const i = await instrumentFor(this.db, r.instrument);
      if (!i) { await this.finish(r.id, null, `Your Exness account does not offer ${r.instrument}.`); return null; }
      const from = r.from_at.getTime();
      this.running = { id: r.id, symbol: i.symbol, from, next: from, to: Math.min(Date.now(), from + DAYS * DAY), bars: [] };
    }
    const r = this.running;
    return { id: r.id, symbol: r.symbol, from: r.next + clock, to: Math.min(r.to, r.next + DAY) + clock };
  }

  async receive(h: { id: string; from: number; to: number; list: Bar[]; error: string | null }, clock: number): Promise<void> {
    const r = this.running;
    if (!r || h.id !== r.id || h.from !== r.next + clock) return; // An answer to an older question.
    if (h.error) { this.running = null; return this.finish(r.id, null, h.error); }
    r.bars.push(...h.list.map(([t, ...x]): Bar => [t - clock, ...x]).filter((b) => b[0] >= r.next && b[0] < r.next + DAY));
    r.next = Math.min(r.to, r.next + DAY);
    if (r.next < r.to) return;
    this.running = null;
    if (!r.bars.length) return this.finish(r.id, null, 'MetaTrader 5 has no prices for that time.');
    try {
      await this.finish(r.id, replay(await this.input(r), r.bars), null);
    } catch (e) {
      console.error('[replay]', e);
      await this.finish(r.id, null, 'This signal could not be replayed. See the system logs.');
    }
  }

  private async finish(id: string, result: ReplayResult | null, error: string | null): Promise<void> {
    await this.db.query('UPDATE replays SET status=$2, result=$3, error=$4 WHERE id=$1', [id, error ? 'FAILED' : 'DONE', result, error]);
    this.bus.publish({ type: 'trades' });
  }

  private async input(r: Running): Promise<ReplayInput> {
    const { rows: [row] } = await this.db.query<{ signal_id: string }>('SELECT signal_id FROM replays WHERE id = $1', [r.id]);
    const s = (await findSignals(this.db, 's.id = $1', [row!.signal_id]))[0]!, a = (await paperAccount(this.db))!, { risk } = await getSettings(this.db);
    const { rows: [k] } = await this.db.query("SELECT * FROM instruments WHERE broker = 'EXNESS' AND symbol = $1", [r.symbol]);
    const { rows: events } = await this.db.query<{ event_type: string; payload: { levels?: SignalLevels; to?: { levels: SignalLevels }; why?: string; event?: ExtractedEvent }; at: Date | null }>(
      'SELECT v.event_type, v.payload, e.occurred_at AS at FROM signal_events v LEFT JOIN source_events e ON e.id = v.source_event_id WHERE v.signal_id = $1 ORDER BY v.id', [s.id]);
    // As received, with your corrections. Later messages are played back at the time they came.
    let levels = events.find((e) => e.event_type === 'NEW_TRADE')?.payload.levels ?? levelsOf(s);
    for (const e of events) if (['approved', 'edited'].includes(e.payload.why ?? '') && e.payload.to) levels = e.payload.to.levels;
    const shifted = Math.abs(r.from - Date.parse(s.signalledAt)) > 60_000;
    return {
      levels, retest: s.retest && levels.entryType !== 'MARKET' ? candleLength(s.timeframe) : null, closeOnly: s.closeOnly, from: r.from, risk, costs: a.costs, swap: k.specification.swap ?? null,
      updates: shifted ? [] : events.filter((e) => e.payload.event && e.at && !['NEW_TRADE', 'STATUS_CHANGE'].includes(e.event_type)).map((e) => ({ t: e.at!.getTime(), event: e.payload.event! })),
      contract: { tickSize: Number(k.tick_size), tickValue: Number(k.tick_value), minLot: Number(k.min_lot), maxLot: k.max_lot === null ? null : Number(k.max_lot), lotStep: Number(k.lot_step), minStopTicks: Number(k.min_stop_ticks ?? 0), tradable: true },
      account: { balance: (await paperFigures(this.db)).account.equity!, currency: a.currency, leverage: a.leverage },
    };
  }
}
