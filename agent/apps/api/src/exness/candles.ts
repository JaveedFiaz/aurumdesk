import { entryPrice, type Candle, type SignalLevels } from '@agent/shared';

export const CANDLE_MS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3, '1h': 3600e3, '4h': 14_400e3, '1d': 86_400e3 } as const;
export type CandleLength = keyof typeof CANDLE_MS;

/** "M15" in a signal is "15m" here. Without a timeframe, 15 minutes, which the channel's charts use. */
export function candleLength(timeframe: string | null): CandleLength {
  const [, unit, n] = /^([MHD])(\d+)$/.exec(timeframe ?? '') ?? [];
  const name = `${n}${unit?.toLowerCase()}`;
  return name in CANDLE_MS ? (name as CandleLength) : '15m';
}

/**
 * Whether a finished candle closed beyond the entry since the signal. `candles` end with the one still running.
 * An entry the price must come back to (a limit) has to be reached first: a candle that never came near it says nothing.
 */
export function closedBeyond(candles: Candle[], s: SignalLevels, since: number, length: CandleLength): boolean {
  const level = retestLevel(s);
  if (level === null) return false;
  // The candle that finished just before the signal counts too: the channel may have waited for it.
  const buy = s.direction === 'BUY';
  let reached = s.entryType !== 'LIMIT';
  for (const c of candles.slice(0, -1).filter((x) => x[0] + 2 * CANDLE_MS[length] > since)) {
    reached ||= c[0] + CANDLE_MS[length] > since && (buy ? c[3] <= level : c[2] >= level);
    if (reached && (buy ? c[4] > level : c[4] < level)) return true;
  }
  return false;
}
/** The far end of the entry range. The trade then waits there as a limit order. */
export const retestLevel = (s: SignalLevels) => entryPrice({ ...s, entryType: 'LIMIT' });
