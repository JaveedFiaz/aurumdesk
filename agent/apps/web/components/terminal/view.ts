import type { Candle, MarketInterval } from '@agent/shared';

/** Where the owner has moved the chart to. Candle widths are in pixels, `shift` counts candles back from the newest. */
export interface Camera {
  key: string; shift: number; step: number;
  /** Where the chart rests: `HOME`, or further left to leave room for the box of an open trade. */
  home: number;
  /** The price range follows the candles until the owner moves or stretches it. */
  auto: boolean; lo: number; hi: number;
  price: number; open: number; slide: number;
  /** Candles a second, while it glides on after a swipe. */
  speed: number;
}
/** Free room right of the newest candle, as on other charts. */
export const HOME = -4;
const MIN_STEP = 1.5, MAX_STEP = 48;
export const camera = (): Camera => ({ key: '', shift: HOME, home: HOME, step: 9.5, auto: true, lo: 0, hi: 0, price: 0, open: 0, slide: 0, speed: 0 });

/** Keeps at least a few candles on screen. */
export function hold(v: Camera, count: number, width: number): void {
  const screen = width / v.step;
  v.shift = Math.max(-screen * 0.7, Math.min(Math.max(HOME, count - Math.min(8, screen * 0.3)), v.shift));
}
/** Moves the candles by this many pixels: to the right shows older ones. */
export function pan(v: Camera, dx: number, dy: number, height: number): void {
  v.shift += dx / v.step;
  if (dy) { const by = (dy / height) * (v.hi - v.lo); v.auto = false; v.lo += by; v.hi += by; }
}
/** Changes the width of the candles. The candle under `x` stays where it is. */
export function zoom(v: Camera, by: number, x: number, width: number): void {
  const step = Math.min(MAX_STEP, Math.max(MIN_STEP, v.step * by)), right = width - x;
  v.shift += right / v.step - right / step;
  v.step = step;
}
/** Stretches the prices around the middle. */
export function stretch(v: Camera, by: number): void {
  const mid = (v.lo + v.hi) / 2, half = ((v.hi - v.lo) / 2) * by;
  if (!(half > mid * 1e-6) || half > mid * 3) return;
  v.auto = false; v.lo = mid - half; v.hi = mid + half;
}
export const goHome = (v: Camera): void => { v.shift = v.home; v.auto = true; v.speed = 0; if (v.step < 4 || v.step > 24) v.step = 9.5; };
export const isAway = (v: Camera): boolean => !v.auto || Math.abs(v.shift - v.home) > 1;
/** Another resting place. A chart that is at rest goes along, one that was moved stays where it is. */
export function rest(v: Camera, home: number): void {
  if (Math.abs(v.shift - v.home) < 0.01) v.shift = home;
  v.home = home;
}

/** Newer candles replace or follow the ones already loaded. With a hole between them, only the new ones are right. */
export function join(old: Candle[], next: Candle[]): Candle[] {
  const first = next[0]?.[0];
  if (first === undefined) return old;
  return !old.length || old.at(-1)![0] < first ? next : [...old.filter((c) => c[0] < first), ...next];
}
/** The last candle that opened at or before this time, or -1. */
export function indexAt(list: Candle[], time: number): number {
  let a = 0, b = list.length - 1, found = -1;
  while (a <= b) { const m = (a + b) >> 1; if (list[m]![0] <= time) { found = m; a = m + 1; } else b = m - 1; }
  return found;
}
const M = 60_000, H = 60 * M, D = 24 * H;
const STEPS = [M, 2 * M, 5 * M, 10 * M, 15 * M, 30 * M, H, 2 * H, 4 * H, 6 * H, 12 * H, D, 2 * D, 7 * D, 14 * D, 28 * D, 91 * D, 364 * D];
/** The shortest usual time step that leaves room for its labels. */
export const timeStep = (candle: number, width: number): number => STEPS.find((s) => s >= candle && (s / candle) * width >= 84) ?? 364 * D;
const LENGTH: Record<MarketInterval, number> = { '1m': M, '5m': 5 * M, '15m': 15 * M, '1h': H, '4h': 4 * H, '1d': D };
/** Time until the newest candle closes, such as "04:32" or "3:04:32". Null when it closed and no new one started: the market rests. */
export function closesIn(opened: number, interval: MarketInterval, now: number): string | null {
  const left = Math.min(LENGTH[interval], opened + LENGTH[interval] - now);
  if (left < -5000) return null;
  const s = Math.max(0, Math.ceil(left / 1000)), two = (n: number) => String(n).padStart(2, '0'), h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
/** Even prices for the lines across the chart. */
export function priceLines(lo: number, hi: number, about: number): number[] {
  const raw = (hi - lo) / about;
  if (!(raw > 0)) return [];
  const unit = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find((k) => k * unit >= raw)! * unit, out: number[] = [];
  for (let p = Math.ceil(lo / step) * step; p <= hi && out.length < 40; p += step) out.push(p);
  return out;
}
