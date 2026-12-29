import { breakevenStop, tidy, type ContractSpec, type ExtractedEvent } from '@agent/shared';

/** One price move. `t` in milliseconds. `smooth`: taken from a candle, so the price passed through everything on the way. */
export interface Tick { t: number; bid: number; ask: number; smooth?: boolean }
export type Side = 'BUY' | 'SELL';
/** An open trade. `targets` are the ones still ahead, nearest first. */
export interface Trade { instrument: string; direction: Side; entry: number; stop: number; targets: number[]; open: number }
export interface Rules { contract: ContractSpec; slippagePct: number; breakeven: Record<string, number> }

export type CloseReason = 'STOP' | 'BREAKEVEN' | 'TARGET' | 'MESSAGE' | 'OWNER' | 'MARGIN';
export type Effect =
  | { type: 'CLOSE'; volume: number; price: number; reason: CloseReason }
  | { type: 'STOP'; stop: number; reason: 'BREAKEVEN' | 'MESSAGE' }
  | { type: 'TARGETS'; targets: number[] };

/** What a message or the owner asks for. A `STOP` without a price means breakeven. */
export type Action = { type: 'STOP'; price: number | null } | { type: 'TARGETS'; prices: number[] } | { type: 'PART'; percent: number } | { type: 'CLOSE'; reason: 'MESSAGE' | 'OWNER' };

const signOf = (d: Side) => (d === 'BUY' ? 1 : -1);
/** The price a trade closes at: the bid for a buy, the ask for a sell. */
export const exitPrice = (d: Side, q: Pick<Tick, 'bid' | 'ask'>) => (d === 'BUY' ? q.bid : q.ask);
export const money = (n: number) => Math.round(tidy(n * 100)) / 100;

/** Rounded up to a full price step, so the simulation never looks better than it should. */
export function slippage(q: Tick, r: Pick<Rules, 'contract' | 'slippagePct'>): number {
  return tidy(Math.ceil(tidy(((q.ask - q.bid) * r.slippagePct) / 100 / r.contract.tickSize)) * r.contract.tickSize);
}
export const openAtMarket = (d: Side, q: Tick, r: Rules) => tidy((d === 'BUY' ? q.ask : q.bid) + signOf(d) * slippage(q, r));
export const closeAtMarket = (d: Side, q: Tick, r: Rules) => tidy(exitPrice(d, q) - signOf(d) * slippage(q, r));

/** Result of closing `volume` at `price`, before costs. */
export const profit = (t: Pick<Trade, 'direction' | 'entry'>, price: number, volume: number, k: ContractSpec) =>
  money(((price - t.entry) * signOf(t.direction) / k.tickSize) * k.tickValue * volume);

/** The price a waiting order fills at, or null while the market has not reached it. */
export function fillWaiting(o: { direction: Side; type: 'LIMIT' | 'STOP'; price: number }, q: Tick, r: Rules): number | null {
  const market = o.direction === 'BUY' ? q.ask : q.bid, sign = signOf(o.direction);
  // A limit fills at its own price, never better.
  if (o.type === 'LIMIT') return (market - o.price) * sign <= 0 ? o.price : null;
  if ((market - o.price) * sign < 0) return null;
  return tidy((q.smooth ? o.price : market) + sign * slippage(q, r));
}

/** Everything one price move does to a trade. The stop is looked at first. */
export function step(t: Trade, q: Tick, r: Rules): Effect[] {
  const sign = signOf(t.direction), exit = exitPrice(t.direction, q), { minLot, lotStep } = r.contract;
  if ((exit - t.stop) * sign <= 0) {
    const reason = (t.stop - t.entry) * sign >= 0 ? 'BREAKEVEN' : 'STOP';
    return [{ type: 'CLOSE', volume: t.open, price: tidy((q.smooth ? t.stop : exit) - sign * slippage(q, r)), reason }];
  }
  const out: Effect[] = [], left = [...t.targets];
  let open = t.open;
  while (open > 0 && left.length && (exit - left[0]!) * sign >= 0) {
    // Equal parts for the targets that are left, as far as the smallest trade size allows. The last part takes the rest.
    const parts = Math.min(left.length, Math.max(1, Math.floor(open / minLot + 1e-9)));
    const volume = parts === 1 ? open : Math.max(minLot, tidy(Math.floor(open / parts / lotStep + 1e-9) * lotStep));
    out.push({ type: 'CLOSE', volume, price: left.shift()!, reason: 'TARGET' });
    open = tidy(open - volume);
  }
  const safe = open > 0 ? breakevenStop({ ...t, price: exit }, r.breakeven) : null;
  if (safe !== null) out.push({ type: 'STOP', stop: safe, reason: 'BREAKEVEN' });
  return out;
}

export function apply(t: Trade, e: Effect): Trade {
  if (e.type === 'STOP') return { ...t, stop: e.stop };
  if (e.type === 'TARGETS') return { ...t, targets: e.targets };
  return { ...t, open: tidy(t.open - e.volume), targets: e.reason === 'TARGET' ? t.targets.slice(1) : t.targets };
}

/** What an update to an open trade means, in the order it is carried out. Empty when there is nothing to do. */
export function actionsOf(e: ExtractedEvent): Action[] {
  if (e.event_type === 'CLOSE_TRADE' || e.event_type === 'CANCEL_SIGNAL') return [{ type: 'CLOSE', reason: 'MESSAGE' }];
  const out: Action[] = [];
  if (e.event_type === 'PARTIAL_CLOSE' && e.close_percent !== null) out.push({ type: 'PART', percent: e.close_percent });
  if (e.stop_to_breakeven || e.stop_loss !== null) out.push({ type: 'STOP', price: e.stop_to_breakeven ? null : e.stop_loss });
  if (e.take_profit.length) out.push({ type: 'TARGETS', prices: e.take_profit });
  return out;
}

/** Carries out one instruction at the current price, or says why it cannot be done. A stop is never moved further away. */
export function carryOut(t: Trade, a: Action, q: Tick, r: Rules): { effect: Effect } | { refused: string } {
  const sign = signOf(t.direction), exit = exitPrice(t.direction, q);
  switch (a.type) {
    case 'CLOSE': return { effect: { type: 'CLOSE', volume: t.open, price: closeAtMarket(t.direction, q, r), reason: a.reason } };
    case 'PART': {
      const { minLot, lotStep } = r.contract;
      if (a.percent >= 100) return carryOut(t, { type: 'CLOSE', reason: 'MESSAGE' }, q, r);
      const wanted = Math.floor((t.open * a.percent) / 100 / lotStep + 1e-9) * lotStep;
      const volume = tidy(Math.min(Math.max(wanted, minLot), t.open - minLot));
      if (volume < minLot) return { refused: `${t.open} lots cannot be divided.` };
      return { effect: { type: 'CLOSE', volume, price: closeAtMarket(t.direction, q, r), reason: 'MESSAGE' } };
    }
    case 'STOP': {
      const stop = a.price ?? t.entry;
      if ((stop - t.stop) * sign <= 0) return { refused: `The stop already stands at ${t.stop}, which is closer.` };
      if ((exit - stop) * sign <= 0) return { refused: a.price === null ? 'The trade is not in profit, so its stop cannot move to the entry.' : `The price is already past ${stop}.` };
      return { effect: { type: 'STOP', stop, reason: 'MESSAGE' } };
    }
    case 'TARGETS': {
      if (a.prices.some((p) => (p - exit) * sign <= 0)) return { refused: 'The price already passed the new target.' };
      return { effect: { type: 'TARGETS', targets: nearestFirst(a.prices, t.direction) } };
    }
  }
}
export const nearestFirst = (targets: number[], d: Side) => [...new Set(targets)].sort((a, b) => (a - b) * signOf(d));

// ---- Swap ---------------------------------------------------------------

/** Swap terms as MetaTrader gives them. `triple`: the weekday charged three times, 0 is Sunday. */
export interface SwapTerms { mode: number; long: number; short: number; triple: number; point: number }

const newYork = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
function newYorkOffset(t: number): number {
  const p = Object.fromEntries(newYork.formatToParts(t).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000;
}
const DAY = 86_400_000;
/** The next 17:00 in New York after `t`, when brokers charge the night. */
export function nextNight(t: number): number {
  const local = t + newYorkOffset(t);
  let at = Math.floor(local / DAY) * DAY + 17 * 3_600_000;
  if (at <= local) at += DAY;
  // Worked out again with the offset of that evening, for the nights the clocks change.
  return at - newYorkOffset(at - newYorkOffset(t));
}
export function nightsCharged(at: number, triple: number): number {
  const day = new Date(at + newYorkOffset(at)).getUTCDay();
  return day === 0 || day === 6 ? 0 : day === triple ? 3 : 1;
}
/** Money for one night. Null when the broker states the swap in a way that is not handled. */
export function swapPerNight(w: SwapTerms, d: Side, volume: number, price: number, k: ContractSpec): number | null {
  const rate = d === 'BUY' ? w.long : w.short;
  const perLot = { 0: 0, 1: ((rate * w.point) / k.tickSize) * k.tickValue, 4: rate, 5: 0, 6: 0 }[w.mode];
  if (w.mode === 5 || w.mode === 6) return money((((price / k.tickSize) * k.tickValue * rate) / 100 / 360) * volume);
  return perLot === undefined || !Number.isFinite(perLot) ? null : money(perLot * volume);
}
