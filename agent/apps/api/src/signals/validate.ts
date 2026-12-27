import { entryPrice, stopPlan, targetDistance, type Reason, type RiskConfig, type SignalLevels, type SignalStatus } from '@agent/shared';

/** Prices of one trade further apart than this are a reading or typing mistake. */
const MAX_DISTANCE = 0.2;
const MIN_CONFIDENCE = 0.8;

export function expiryOf(signalledAt: Date, entryType: SignalLevels['entryType'], risk: RiskConfig): Date {
  const ms = entryType === 'LIMIT' || entryType === 'STOP' ? risk.pendingSignalHours * 3_600_000 : risk.marketSignalMinutes * 60_000;
  return new Date(signalledAt.getTime() + ms);
}

/** The reasons that depend on the owner's limits. They are found again when the limits change. */
export const LIMIT_CODES = ['instrument_blocked', 'stop_no_rule', 'target_close'];
export function limitReasons(s: SignalLevels, risk: RiskConfig): Reason[] {
  if (!s.instrument) return [];
  if (risk.blockedInstruments.includes(s.instrument)) return [{ level: 'REJECT', code: 'instrument_blocked', message: `${s.instrument} is on your blocked list.` }];
  if (s.stopLoss === null) return [];
  const out: Reason[] = [], plan = stopPlan(s, risk.stopDistances), entry = entryPrice(s);
  if (!plan.own) out.push({ level: 'CONFIRM', code: 'stop_no_rule', message: `You have not set a stop distance for ${s.instrument}. Approving uses the signal's own stop, ${s.stopLoss}.` });
  const target = entry === null ? null : targetDistance(entry, s.takeProfit);
  if (target !== null && plan.distance !== null && target < plan.distance) {
    out.push({ level: 'CONFIRM', code: 'target_close', message: `The nearest target is ${target} away, closer than the stop at ${plan.distance}.` });
  }
  return out;
}

/** Pure checks on one signal. Everything that depends on other signals is in the engine. */
export function validate(
  s: SignalLevels,
  o: { risk: RiskConfig; ambiguities: string[]; confidence: number },
): Reason[] {
  const out: Reason[] = [];
  const add = (level: Reason['level'], code: string, message: string) => out.push({ level, code, message });

  if (!s.instrument) add('FIX', 'instrument_missing', 'The instrument is not clear.');
  if (!s.direction) add('FIX', 'direction_missing', 'It is not clear whether to buy or sell.');
  if (!s.entryType) add('FIX', 'entry_missing', 'The entry is not clear.');
  else if (s.entryType !== 'MARKET' && s.entryMin === null) add('FIX', 'entry_missing', 'A limit or stop order needs a price.');
  if (s.stopLoss === null) {
    // A distance in pips is a stop loss that was given, so a person can still supply the price.
    if (o.ambiguities.some((a) => a.startsWith('The stop loss is given as a distance'))) add('FIX', 'stop_missing', 'The stop loss needs a price.');
    else add('REJECT', 'stop_missing', 'There is no stop loss.');
  }
  if (!s.takeProfit.length) add('FIX', 'target_missing', 'There is no take profit.');

  const entry = [s.entryMin, s.entryMax].filter((p) => p !== null);
  const reference = entry[0] ?? s.stopLoss;
  if (reference !== null && reference !== undefined) {
    const far = [...entry, s.stopLoss, ...s.takeProfit].filter((p): p is number => p !== null && Math.abs(p / reference - 1) > MAX_DISTANCE);
    if (far.length) add('FIX', 'price_implausible', `These prices do not fit the others: ${far.join(', ')}.`);
  }
  if (s.direction && !out.some((r) => r.code === 'price_implausible')) {
    const sign = s.direction === 'BUY' ? 1 : -1;
    const beyond = (a: number, b: number) => (a - b) * sign > 0;
    const side = (up: boolean) => (up === (s.direction === 'BUY') ? 'above' : 'below');
    if (s.stopLoss !== null && entry.some((p) => !beyond(p, s.stopLoss!))) add('FIX', 'stop_wrong_side', `For a ${s.direction.toLowerCase()}, the stop loss must be ${side(false)} the entry.`);
    if (entry.length && s.takeProfit.some((t) => entry.some((p) => !beyond(t, p)))) add('FIX', 'target_wrong_side', `For a ${s.direction.toLowerCase()}, every take profit must be ${side(true)} the entry.`);
    if (!entry.length && s.stopLoss !== null && s.takeProfit.some((t) => !beyond(t, s.stopLoss!))) add('FIX', 'target_wrong_side', 'The stop loss and take profit are on the wrong sides.');
  }
  out.push(...limitReasons(s, o.risk));
  for (const a of o.ambiguities) add('CONFIRM', 'ambiguous', a);
  if (o.confidence < MIN_CONFIDENCE && !o.ambiguities.length) add('CONFIRM', 'low_confidence', 'The reading is not certain enough.');
  return out;
}

export function statusFor(reasons: Reason[]): Extract<SignalStatus, 'PENDING' | 'NEEDS_APPROVAL' | 'REJECTED'> {
  if (reasons.some((r) => r.level === 'REJECT')) return 'REJECTED';
  return reasons.some((r) => r.level !== 'NOTE') ? 'NEEDS_APPROVAL' : 'PENDING';
}

/** Two signals with the same key ask for exactly the same trade. */
/** Equal for the same trade, even when one message says "limit" and the other "now". */
export const tradeKey = (s: SignalLevels) => dedupeKey({ ...s, entryType: null });
export const dedupeKey = (s: SignalLevels) =>
  [s.instrument, s.direction, s.entryType, s.entryMin, s.entryMax, s.stopLoss, [...s.takeProfit].sort((a, b) => a - b).join('/')].join('|');
