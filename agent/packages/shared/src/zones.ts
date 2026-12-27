import type { Candle } from './index.js';

export interface Zone { side: 'BUY' | 'SELL'; low: number; high: number; /** Open time of the candle where it began. */ from: number; /** How often the price turned there. */ touches: number }

const SPAN = 4, PER_SIDE = 2;

/**
 * Areas where the price turned before: below the price buyers stepped in, above it sellers did. An area ends when a
 * candle closes through it. Only for looking at: no trade is ever opened, changed or sized because of one.
 */
export function findZones(candles: Candle[]): Zone[] {
  if (candles.length < SPAN * 4) return [];
  const price = candles.at(-1)![4], size = candles.reduce((n, c) => n + c[2] - c[3], 0) / candles.length;
  if (!(size > 0)) return [];
  const out: Zone[] = [];
  for (const side of ['BUY', 'SELL'] as const) {
    const buy = side === 'BUY', found: (Zone & { at: number })[] = [];
    // The candle that is still moving, and the ones too close to it, cannot be a turning point yet.
    for (let i = SPAN; i < candles.length - SPAN; i++) {
      const c = candles[i]!, near = candles.slice(i - SPAN, i + SPAN + 1);
      if (buy ? near.some((x) => x[3] < c[3]) : near.some((x) => x[2] > c[2])) continue;
      const deep = Math.min(size * 1.2, Math.max(size * 0.4, buy ? Math.min(c[1], c[4]) - c[3] : c[2] - Math.max(c[1], c[4])));
      const low = buy ? c[3] : c[2] - deep, high = buy ? c[3] + deep : c[2];
      if (candles.slice(i + 1).some((x) => (buy ? x[4] < low : x[4] > high))) continue;
      const same = found.find((z) => z.low <= high && z.high >= low);
      if (!same) found.push({ side, low, high, from: c[0], touches: 1, at: i });
      else {
        // Neighbouring candles at the same price are one turn.
        if (i - same.at > SPAN) same.touches++;
        same.at = i;
        // It may not grow into one area as tall as the chart.
        if (Math.max(same.high, high) - Math.min(same.low, low) <= size * 2) { same.low = Math.min(same.low, low); same.high = Math.max(same.high, high); }
      }
    }
    out.push(...found.filter((z) => (buy ? z.high <= price + size : z.low >= price - size)).sort((a, b) => b.touches - a.touches || (buy ? b.high - a.high : a.low - b.low)).slice(0, PER_SIDE).map(({ at: _, ...z }) => z));
  }
  return out;
}
