import type { Candle } from './index.js';

export interface Zone {
  side: 'BUY' | 'SELL'; low: number; high: number;
  /** Open time of the candle where it began. */
  from: number;
  /** How often the price turned there. */
  touches: number;
}
export type Trend = 'UP' | 'DOWN' | 'FLAT';
export const PLAN_LENGTHS = ['15m', '1h', '4h'] as const;
export type PlanLength = (typeof PLAN_LENGTHS)[number];
/** An area found on longer candles. What is known about it is listed, not scored: see docs/AREAS.md for how little that says about winning. */
export interface Area extends Zone {
  /** The candle lengths that show it. */
  lengths: PlanLength[];
  /** The price broke through it, and it now works from the other side. */
  flipped: boolean;
  /** Yesterday's high or low lies in it. */
  yesterday: boolean;
  /** A stop just beyond it, the near edge of the next area on the other side, and how the two distances compare. */
  stop: number; target: number | null; ratio: number | null;
}
export interface MarketPlan {
  id: string; name: string; instrument: string; exact: boolean; price: number;
  trends: Record<PlanLength, Trend>;
  /** Relative strength index of the 1 hour candles, 0 to 100. */
  rsi: number | null;
  /** How far the price usually moves in one hour. */
  hourly: number;
  yesterday: { high: number; low: number } | null;
  /** Up to three on each side, nearest first. */
  areas: Area[];
}
export interface PlanView { source: 'EXNESS' | 'BINANCE'; at: string; markets: MarketPlan[] }

const SPAN = 4, PER_SIDE = 2;
interface Turn extends Zone { flipped: boolean; at: number }

/** Every place where the price turned and that still counts, whichever side of the price it is on. */
function turns(candles: Candle[], flips: boolean): { list: Turn[]; size: number } {
  if (candles.length < SPAN * 4) return { list: [], size: 0 };
  const size = candles.reduce((n, c) => n + c[2] - c[3], 0) / candles.length, list: Turn[] = [];
  if (!(size > 0)) return { list, size: 0 };
  for (const low_ of [true, false]) {
    const found: Turn[] = [];
    // The candle that is still moving, and the ones too close to it, cannot be a turning point yet.
    for (let i = SPAN; i < candles.length - SPAN; i++) {
      const c = candles[i]!;
      let turned = true;
      for (let j = i - SPAN; j <= i + SPAN && turned; j++) turned = low_ ? candles[j]![3] >= c[3] : candles[j]![2] <= c[2];
      if (!turned) continue;
      const deep = Math.min(size * 1.2, Math.max(size * 0.4, low_ ? Math.min(c[1], c[4]) - c[3] : c[2] - Math.max(c[1], c[4])));
      const low = low_ ? c[3] : c[2] - deep, high = low_ ? c[3] + deep : c[2];
      // A close through it ends it. Once more the other way ends it for good.
      const after = (from: number, up: boolean) => { for (let j = from; j < candles.length; j++) if (up ? candles[j]![4] > high : candles[j]![4] < low) return j; return -1; };
      const broken = after(i + 1, !low_);
      if (broken >= 0 && (!flips || after(broken + 1, low_) >= 0)) continue;
      const buy = low_ === (broken < 0);
      const side = buy ? 'BUY' : 'SELL', same = found.find((z) => z.side === side && z.low <= high && z.high >= low);
      if (!same) found.push({ side, low, high, from: c[0], touches: 1, flipped: broken >= 0, at: i });
      else {
        // Neighbouring candles at the same price are one turn.
        if (i - same.at > SPAN) same.touches++;
        same.at = i; same.flipped &&= broken >= 0;
        // It may not grow into one area as tall as the chart.
        if (Math.max(same.high, high) - Math.min(same.low, low) <= size * 2) { same.low = Math.min(same.low, low); same.high = Math.max(same.high, high); }
      }
    }
    list.push(...found);
  }
  return { list, size };
}
const beside = (z: Zone, price: number, room: number) => (z.side === 'BUY' ? z.high <= price + room : z.low >= price - room);

/**
 * Areas where the price turned before: below the price buyers stepped in, above it sellers did. An area ends when a
 * candle closes through it. Only for looking at: no trade is ever opened, changed or sized because of one.
 */
export function findZones(candles: Candle[]): Zone[] {
  const { list, size } = turns(candles, false), price = candles.at(-1)?.[4] ?? 0;
  return (['BUY', 'SELL'] as const).flatMap((side) => list.filter((z) => z.side === side && beside(z, price, size))
    .sort((a, b) => b.touches - a.touches || (side === 'BUY' ? b.high - a.high : a.low - b.low)).slice(0, PER_SIDE)
    .map(({ side: s, low, high, from, touches }) => ({ side: s, low, high, from, touches })));
}

/** Running average that follows newer prices more closely. */
export function average(values: number[], n: number): number[] { let e = values[0]!; return values.map((v) => (e += (v - e) * (2 / (n + 1)))); }

export function trendOf(candles: Candle[]): Trend {
  if (candles.length < 60) return 'FLAT';
  const closes = candles.map((c) => c[4]), fast = average(closes, 20).at(-1)!, slow = average(closes, 50).at(-1)!, price = closes.at(-1)!;
  return fast > slow && price > slow ? 'UP' : fast < slow && price < slow ? 'DOWN' : 'FLAT';
}

export function rsiOf(candles: Candle[], n = 14): number | null {
  if (candles.length < n * 3) return null;
  let up = 0, down = 0;
  for (let i = 1; i < candles.length; i++) {
    const move = candles[i]![4] - candles[i - 1]![4], k = i <= n ? 1 / i : 1 / n;
    up += (Math.max(0, move) - up) * k; down += (Math.max(0, -move) - down) * k;
  }
  return up + down === 0 ? 50 : (100 * up) / (up + down);
}

const DAY = 86_400_000;
function yesterdayOf(hours: Candle[]): MarketPlan['yesterday'] {
  const today = Math.floor(hours.at(-1)![0] / DAY), days = hours.filter((c) => Math.floor(c[0] / DAY) < today), last = days.at(-1);
  // On a Monday this is Friday.
  const list = last ? days.filter((c) => Math.floor(c[0] / DAY) === Math.floor(last[0] / DAY)) : [];
  return list.length < 6 ? null : { high: Math.max(...list.map((c) => c[2])), low: Math.min(...list.map((c) => c[3])) };
}
/** Areas, trends and key prices of one market, from candles of three lengths. Only for looking at, like the zones above. */
export function planOf(m: Pick<MarketPlan, 'id' | 'name' | 'instrument' | 'exact'>, sets: Record<PlanLength, Candle[]>): MarketPlan {
  const price = sets['15m'].at(-1)![4], trends = Object.fromEntries(PLAN_LENGTHS.map((l) => [l, trendOf(sets[l])])) as Record<PlanLength, Trend>;
  const hours = sets['1h'], recent = hours.slice(-50), hourly = recent.reduce((n, c) => n + c[2] - c[3], 0) / recent.length, yesterday = yesterdayOf(hours);
  const all: (Turn & { lengths: PlanLength[] })[] = [];
  // From the longest candles to the shortest, which then narrow the area.
  for (const l of [...PLAN_LENGTHS].reverse()) for (const z of turns(sets[l], true).list) {
    const same = all.find((x) => x.side === z.side && x.low <= z.high && x.high >= z.low);
    if (!same) { all.push({ ...z, lengths: [l] }); continue; }
    if (!same.lengths.includes(l)) {
      same.lengths.push(l);
      same.low = Math.max(same.low, z.low); same.high = Math.min(same.high, z.high);
      const thin = hourly * 0.15 - (same.high - same.low) / 2;
      if (thin > 0) { same.low -= thin; same.high += thin; }
    }
    same.touches = Math.max(same.touches, z.touches); same.flipped &&= z.flipped; same.from = Math.min(same.from, z.from);
  }
  const near = (side: Zone['side']) => {
    const list = all.filter((z) => z.side === side && z.low > 0 && beside(z, price, hourly * 0.5)), seen = list.filter((z) => z.lengths.length > 1 || z.touches > 1), away = (z: Zone) => Math.abs((side === 'BUY' ? z.high : z.low) - price);
    // Places the price turned at only once fill up what is missing.
    return [...seen.sort((a, b) => away(a) - away(b)), ...list.filter((z) => !seen.includes(z)).sort((a, b) => away(a) - away(b))].slice(0, 3).sort((a, b) => away(a) - away(b));
  };
  const [buy, sell] = [near('BUY'), near('SELL')];
  const areas = [...buy, ...sell].map((z): Area => {
    const up = z.side === 'BUY', entry = up ? z.high : z.low, stop = up ? z.low - hourly * 0.25 : z.high + hourly * 0.25;
    const target = (up ? sell.map((x) => x.low).filter((p) => p > entry).sort((a, b) => a - b) : buy.map((x) => x.high).filter((p) => p < entry).sort((a, b) => b - a))[0] ?? null;
    const inside = (p: number) => p >= z.low && p <= z.high;
    return { side: z.side, low: z.low, high: z.high, from: z.from, touches: z.touches, lengths: z.lengths, flipped: z.flipped, yesterday: yesterday !== null && (inside(yesterday.high) || inside(yesterday.low)), stop, target, ratio: target === null ? null : Math.abs(target - entry) / Math.abs(entry - stop) };
  });
  return { ...m, price, trends, rsi: rsiOf(hours), hourly, yesterday, areas };
}
