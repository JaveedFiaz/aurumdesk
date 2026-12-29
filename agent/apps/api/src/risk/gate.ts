import { entryPrice, fixedLots, sizePosition, stopPlan, targetDistance, tidy, type ContractSpec, type Controls, type RiskConfig, type SignalLevels, type SignalStatus } from '@agent/shared';

/** Prices older than this are not used. */
const MAX_QUOTE_AGE_MS = 10_000;

/** From Exness, or for paper trades only an estimate of it (estimate.ts). The dashboard's public prices must never arrive here. */
export interface Quote { source: 'EXNESS' | 'ESTIMATE'; bid: number; ask: number; at: Date; open: boolean }
export interface Account { equity: number; freeMargin: number; currency: string; /** The broker's leverage, for example 200. */ leverage: number }
export interface Costs { /** Opening and closing one lot, in the account's currency. */ commissionPerLot: number; /** How much further than the stop a trade may close, as a price distance. */ slippage: number }
export type Contract = ContractSpec & { tradable: boolean; /** Closest a stop may be, in ticks. */ minStopTicks: number };

export interface GateInput {
  /** `reasons`: codes of the questions shown with the signal. */
  signal: SignalLevels & { status: SignalStatus; expiresAt: Date | null; reasons: string[] };
  controls: Controls;
  risk: RiskConfig;
  account: Account;
  quote: Quote;
  contract: Contract;
  costs: Costs;
  /** Null when the equity at the start of the day is not known. */
  day: { startEquity: number; /** Result of everything closed today, costs included. */ realized: number } | null;
  /** Trades of this trading day that ended with a loss. */
  losses?: number;
  /** Everything open or on its way. `risk` is the loss if it hits its stop, null when it has none. `exposure` is its market value. */
  open: { risk: number | null; exposure: number }[];
  /** This signal already led to an order. */
  used: boolean;
  now: Date;
  /** Simulated money: an estimated Exness price is good enough. */
  paper?: boolean;
}

/** ask: a person must agree. Approving the signal does that, but only for questions that were shown at the time. */
export interface Check { id: string; result: 'ok' | 'ask' | 'no'; message: string }
export interface Decision {
  outcome: 'PASS' | 'ASK' | 'BLOCK';
  checks: Check[];
  entry: number | null;
  stop: number | null;
  volume: number | null;
  /** Money lost at the stop, costs included. */
  risk: number | null;
}

export const lossStop = (losses: number) => `${losses} trades lost today, so nothing new opens until the next trading day.`;

/** Every rule a trade must pass. Pure and deterministic: the same input always gives the same answer. */
export function checkTrade(i: GateInput): Decision {
  const { signal: s, risk: r, controls: c, account: a, quote: q, contract: k, costs } = i;
  const checks: Check[] = [];
  const check = (id: string, bad: boolean, no: string, ok: string, question?: string) => {
    const agreed = question !== undefined && s.status === 'APPROVED' && s.reasons.includes(question);
    checks.push({ id, result: !bad || agreed ? 'ok' : question ? 'ask' : 'no', message: !bad ? ok : agreed ? `${no} You approved this.` : no });
    return !bad;
  };
  const money = (n: number) => `${n.toFixed(2)} ${a.currency}`;
  const end = (plan: Partial<Decision> = {}): Decision => {
    const outcome = checks.some((x) => x.result === 'no') ? 'BLOCK' : checks.some((x) => x.result === 'ask') ? 'ASK' : 'PASS';
    return { outcome, checks, entry: null, stop: null, volume: null, risk: null, ...plan };
  };

  // May anything be traded now?
  check('emergency', c.emergencyStop, 'The emergency stop is active.', 'No emergency stop.');
  check('switch', !c.newTradingEnabled, 'New trading is off.', 'New trading is on.');
  check('lock', c.dailyLockUntil !== null, 'New trading is locked after the daily loss limit.', 'No daily loss lock.');
  const losses = i.losses ?? 0;
  check('losses', losses >= r.maxLosingTrades, lossStop(losses), `${losses} of ${r.maxLosingTrades} losing trades today.`);
  const numbers = [a.equity, a.freeMargin, a.leverage, q.bid, q.ask, k.tickSize, k.tickValue, k.lotStep, k.minLot];
  const sound = numbers.every(Number.isFinite) && a.equity > 0 && a.leverage > 0 && q.bid > 0 && q.ask >= q.bid && k.tickSize > 0 && k.tickValue > 0 && k.lotStep > 0 && k.minLot > 0
    && Number.isFinite(costs.commissionPerLot) && costs.commissionPerLot >= 0 && Number.isFinite(costs.slippage) && costs.slippage >= 0;
  if (!check('data', !sound, 'The account, price or contract details are incomplete.', 'Account, price and contract details are complete.')) return end();

  // The signal itself.
  check('state', s.status !== 'PENDING' && s.status !== 'APPROVED', 'The signal is not clear or approved.', 'The signal is clear or approved.');
  check('age', !s.expiresAt || s.expiresAt <= i.now, 'The signal has expired.', 'The signal is still valid.');
  check('repeat', i.used, 'This signal was already used for a trade.', 'First trade for this signal.');
  check('blocked', !!s.instrument && r.blockedInstruments.includes(s.instrument), `${s.instrument} is on your blocked list.`, 'The market is not on your blocked list.');
  if (!check('complete', !s.instrument || !s.direction || !s.entryType || s.stopLoss === null || !s.takeProfit.length || (s.entryType !== 'MARKET' && s.entryMin === null),
    'The signal is incomplete.', 'Entry, stop and target are present.')) return end();

  // The market.
  check('source', q.source !== 'EXNESS' && !(i.paper && q.source === 'ESTIMATE'), 'The price is not from Exness.', q.source === 'ESTIMATE' ? 'The price is an estimate of the Exness price. Enough for a paper trade.' : 'The price is from Exness.');
  check('market', !k.tradable || !q.open, 'The market is closed or not tradable.', 'The market is open.');
  const age = i.now.getTime() - q.at.getTime();
  check('quote', !(Math.abs(age) <= MAX_QUOTE_AGE_MS), 'The price is too old.', 'The price is current.');

  const buy = s.direction === 'BUY', sign = buy ? 1 : -1;
  const market = buy ? q.ask : q.bid;
  const entry = s.entryType === 'MARKET' ? market : entryPrice(s)!;
  const plan = stopPlan(s, r.stopDistances, entry);
  // Rounded to a price the broker accepts, towards the entry, so the loss never grows.
  const ticks = plan.stop! / k.tickSize;
  const stop = tidy((buy ? Math.ceil(ticks - 1e-6) : Math.floor(ticks + 1e-6)) * k.tickSize);
  const distance = tidy((entry - stop) * sign);
  if (!check('stop', !(distance > 0) || stop <= 0, 'The stop loss is on the wrong side of the entry.', `Stop ${stop}, ${distance} from the entry.`)) return end({ entry });
  check('stop_rule', !plan.own, `No stop distance is set for ${s.instrument}, so the signal's own stop is used.`, 'Your own stop distance is used.', 'stop_no_rule');
  check('stop_near', distance < k.minStopTicks * k.tickSize, 'The stop is closer than the broker allows.', 'The broker accepts this stop distance.');
  const reached = (price: number, level: number, dir: number) => (price - level) * dir >= 0;
  // A closing price: what the position could be sold or bought back for.
  const exit = buy ? q.bid : q.ask;
  // Before a breakout the price is on the other side of the entry, often beyond the stop. That is normal.
  check('invalid', s.entryType !== 'STOP' && reached(exit, s.stopLoss!, -sign), "The price already reached the signal's own stop.", "The price has not reached the signal's own stop.");
  check('target', s.takeProfit.some((t) => reached(entry, t, sign) || reached(exit, t, sign)), 'The price already reached a target.', 'The targets are still ahead.');
  const target = targetDistance(entry, s.takeProfit)!;
  check('reward', target < distance, `The nearest target is ${target} away, closer than the stop at ${distance}.`, 'The nearest target is at least as far as the stop.', 'target_close');
  if (s.entryType === 'MARKET') {
    const worst = entryPrice(s), drift = worst === null ? 0 : tidy((market - worst) * sign), most = tidy((distance * r.maxEntryDriftPctOfStop) / 100);
    check('drift', drift > most, `The price moved ${drift} past the entry. At most ${most} is allowed.`, 'The price is still close to the entry.');
  } else {
    // A limit waits for a better price and a stop order for a worse one. Past that point the moment is gone.
    check('drift', s.entryType === 'LIMIT' ? reached(market, entry, -sign) : reached(market, entry, sign), 'The price already passed the entry.', 'The price has not reached the entry yet.');
  }
  const spread = tidy(q.ask - q.bid), widest = tidy((distance * r.maxSpreadPctOfStop) / 100);
  check('spread', spread > widest, `The spread is ${spread}. At most ${widest} is allowed.`, `The spread is ${spread}.`);

  // The account.
  check('trades', i.open.length >= r.maxOpenTrades, `${i.open.length} trades are open. ${r.maxOpenTrades} are allowed.`, `${i.open.length} of ${r.maxOpenTrades} trades open.`);
  const unlimited = i.open.some((o) => o.risk === null || !Number.isFinite(o.risk) || !Number.isFinite(o.exposure));
  check('open_stops', unlimited, 'An open trade has no stop loss, so its risk is unknown.', 'Every open trade has a stop loss.');
  if (!check('day', !i.day || !(i.day.startEquity > 0) || !Number.isFinite(i.day.realized), "Today's starting equity is not known.", "Today's starting equity is known.")) return end({ entry, stop });
  const { startEquity, realized } = i.day!;
  const dayLimit = (startEquity * r.maxDailyLossPct) / 100, lost = startEquity - a.equity;
  check('daily_loss', lost >= dayLimit, `Today's loss of ${money(lost)} reached the limit of ${money(dayLimit)}.`, `Daily loss limit of ${money(dayLimit)} not reached.`);
  if (unlimited) return end({ entry, stop });

  // The size. The smallest budget decides, so a trade can only shrink because of what is already open or lost.
  // A size the owner fixed is traded as it is or not at all.
  const lots = fixedLots(s.instrument, r.fixedLots);
  const openRisk = i.open.reduce((n, o) => n + o.risk!, 0);
  const budget = Math.max(0, Math.min(lots === null ? (a.equity * r.riskPerTradePct) / 100 : Infinity, (a.equity * r.maxCombinedRiskPct) / 100 - openRisk, dayLimit + Math.min(0, realized) - openRisk));
  const perLot = (entry * k.tickValue) / k.tickSize; // Market value of one lot.
  const exposure = i.open.reduce((n, o) => n + o.exposure, 0);
  const maxVolume = Math.max(0, Math.min((a.equity * r.maxLeverage - exposure) / perLot, (a.freeMargin * a.leverage) / perLot));
  const size = sizePosition({ budget, distance, spec: k, ...costs, maxVolume });
  if (lots !== null) {
    const loss = tidy((size.smallestRisk / k.minLot) * lots), whole = Math.abs(lots / k.lotStep - Math.round(lots / k.lotStep)) < 1e-6;
    check('lots', !whole || lots < k.minLot || lots > (k.maxLot ?? Infinity), `The broker does not accept your size of ${lots} lots.`, `Your own size of ${lots} lots is used.`);
    check('size', !(loss <= budget + 1e-9), `Your size of ${lots} lots would risk ${money(loss)}. Your combined and daily limits leave ${money(budget)}.`, `Risk is within ${money(budget)}.`);
    check('leverage', !(lots <= maxVolume + 1e-9), 'There is not enough free margin, or your leverage limit is reached.', 'Leverage and margin are within the limits.');
    return end({ entry, stop, volume: lots, risk: loss });
  }
  const fits = size.smallestRisk <= budget + 1e-9;
  check('size', size.volume === 0 && !fits, `The smallest trade would risk ${money(size.smallestRisk)}. ${money(budget)} is allowed.`, `Risk is within ${money(budget)}.`);
  check('leverage', size.volume === 0 && fits, 'There is not enough free margin, or your leverage limit is reached.', 'Leverage and margin are within the limits.');
  return end({ entry, stop, ...(size.volume > 0 && { volume: size.volume, risk: size.risk }) });
}
