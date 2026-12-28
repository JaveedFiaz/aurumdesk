'use client';
import type { Candle, Market, MarketInterval, MarketPlan, MarketView, PlanView, Signal } from '@agent/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText } from '../../lib/api';
import { join } from './view';

export const COLOR: Record<string, string> = { GOLD: '#ffc94d', BTC: '#ff9f5a', ETH: '#a9b8ff', EUR: '#7fd1ff', XAG: '#d5dde6', GBP: '#c3a6ff', JPY: '#ff9ec4', OIL: '#7ef0c0', SOL: '#c3a6ff', BNB: '#ffe27a', XRP: '#f2f6f8', ADA: '#7ef0c0' };

/** Candles as they arrive, and moved to the estimated Exness price for everything that is shown. */
export type Shown = Market & { raw?: Candle[] };
const moved = (list: Candle[], by: number) => list.map(([t, o, h, l, c, v]): Candle => [t, o + by, h + by, l + by, c + by, v]);
const show = (m: Market): Shown => (m.shift ? { ...m, raw: m.candles, candles: moved(m.candles, m.shift) } : m);
/** Areas found on public prices, moved like the candles. */
export function movePlan(p: MarketPlan, m?: Market): MarketPlan {
  const by = m?.shift;
  if (!by) return p;
  return { ...p, name: m.name, exact: m.exact, price: p.price + by, yesterday: p.yesterday && { high: p.yesterday.high + by, low: p.yesterday.low + by },
    areas: p.areas.map((z) => ({ ...z, low: z.low + by, high: z.high + by, stop: z.stop + by, target: z.target === null ? null : z.target + by })) };
}

/** Prices every second while the page is visible. After the first time only the newest candles are fetched. Old prices stay on screen with a warning. */
export function useMarkets(interval: MarketInterval) {
  const [state, set] = useState<{ view: MarketView | null; error: string }>({ view: null, error: '' });
  useEffect(() => {
    let stop = false, timer: ReturnType<typeof setTimeout>, held: MarketView | null = null, fullAt = 0;
    const load = async () => {
      if (!document.hidden) {
        try {
          // Right after connecting, MetaTrader is still loading older candles. Until they are here, all are fetched again now and then.
          const short = held?.markets.some((m) => m.candles.length < 120) && Date.now() - fullAt > 5000, tail = held && !short;
          let view = await api<MarketView>('GET', `/market?interval=${interval}${tail ? '&tail=4' : ''}`);
          if (!tail) fullAt = Date.now();
          if (held && tail) {
            const old = new Map(held.markets.map((m) => [m.id, m.candles]));
            // After a pause, or with other markets, the newest candles do not fit on the old ones.
            const fits = view.source === held.source && view.markets.length === held.markets.length && view.markets.every((m) => (old.get(m.id)?.at(-1)?.[0] ?? -1) >= m.candles[0]![0]);
            view = fits ? { ...view, markets: view.markets.map((m) => ({ ...m, candles: join(old.get(m.id)!, m.candles).slice(-120) })) } : await api<MarketView>('GET', `/market?interval=${interval}`);
          }
          held = view;
          if (!stop) set({ view, error: '' });
        }
        catch (e) { if (!stop) set((s) => ({ ...s, error: errorText(e) })); }
      }
      if (!stop) timer = setTimeout(load, 1000);
    };
    void load();
    return () => { stop = true; clearTimeout(timer); };
  }, [interval]);
  // After switching the candle length, the previous candles are not shown under the new name.
  const markets = useMemo(() => (state.view?.interval === interval ? state.view.markets.map(show) : null), [state.view, interval]);
  return { markets, source: state.view?.source ?? null, error: state.error };
}

/** The areas of every market, worked out by the agent about every two minutes. */
export function usePlans(): { plans: PlanView | null; error: string } {
  const [state, set] = useState<{ plans: PlanView | null; error: string }>({ plans: null, error: '' });
  useEffect(() => {
    let stop = false, timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let wait = 60_000;
      if (!document.hidden) {
        try { const plans = await api<PlanView>('GET', '/market/areas', undefined, 20); if (!stop) set({ plans, error: '' }); if (!plans.markets.length) wait = 5_000; }
        catch (e) { wait = 10_000; if (!stop) set((s) => ({ ...s, error: errorText(e) })); }
      } else wait = 5_000;
      if (!stop) timer = setTimeout(load, wait);
    };
    void load();
    return () => { stop = true; clearTimeout(timer); };
  }, []);
  return state;
}

/** All loaded candles of the market on the chart. `older` fetches more when the chart is moved back. */
export function useCandles(m: Shown | null, interval: MarketInterval, source: string | null) {
  const key = m ? `${source} ${m.id} ${interval}` : '';
  const store = useRef<{ key: string; list: Candle[]; from: Candle[] | null; busy: boolean; done: boolean }>({ key: '', list: [], from: null, busy: false, done: false });
  const [, draw] = useState(0);
  const s = store.current, raw = m ? m.raw ?? m.candles : null;
  if (s.key !== key) store.current = { key, list: raw ?? [], from: raw, busy: false, done: false };
  else if (raw && s.from !== raw) { const list = join(s.list, raw); if (list === raw || list[0]![0] < (s.list[0]?.[0] ?? 0)) s.done = false; s.list = list; s.from = raw; }
  const older = useCallback(async () => {
    const at = store.current, id = at.key.split(' ')[1], length = at.key.split(' ')[2];
    if (at.busy || at.done || !at.list.length) return;
    at.busy = true;
    try {
      const { candles } = await api<{ candles: Candle[] }>('GET', `/market/history?id=${id}&interval=${length}&before=${at.list[0]![0]}`);
      if (store.current !== at) return;
      const more = candles.filter((c) => c[0] < at.list[0]![0]);
      if (more.length) at.list = [...more, ...at.list];
      // Enough for a long look back, without filling the phone's memory.
      at.done = more.length < 2 || at.list.length > 6000;
      draw((n) => n + 1);
    } catch { await new Promise((r) => setTimeout(r, 3000)); }
    finally { at.busy = false; }
  }, []);
  const now = store.current.list, by = m?.shift;
  const list = useMemo(() => (by ? moved(now, by) : now), [now, by]);
  return { list, older };
}

export const last = (m: Market) => m.candles.at(-1)![4];
export const change = (m: Market) => (last(m) / m.candles[0]![1] - 1) * 100;
/** Where the price stands between the lowest and highest price on screen, 0 to 1. */
export function place(m: Market): number {
  const lo = Math.min(...m.candles.map((c) => c[3])), hi = Math.max(...m.candles.map((c) => c[2]));
  return hi > lo ? (last(m) - lo) / (hi - lo) : 0.5;
}
/** `like` is the price whose decimals fit, for a distance. */
export function priceText(value: number, like = value): string {
  const n = like, d = n >= 1000 ? 2 : n >= 10 ? 3 : 5;
  return value.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
}
export const pct = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;

export type Answer = 'yes' | 'ask' | 'no';
/** The agent's own checks. The codes are the reasons the engine gives, so nothing here is decided by the dashboard. */
export const CHECKS = [
  { name: 'market', codes: ['instrument_missing', 'instrument_blocked'], icon: 'M3 3v16a2 2 0 0 0 2 2h16M7 16l4-5 4 3 5-7' },
  { name: 'side', codes: ['direction_missing'], icon: 'm21 16-4 4-4-4M17 20V4M3 8l4-4 4 4M7 4v16' },
  { name: 'entry', codes: ['entry_missing', 'moved_on'], icon: 'm10 17 5-5-5-5M15 12H3M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4' },
  { name: 'stop', codes: ['stop_missing', 'stop_wrong_side', 'stop_no_rule'], icon: 'M8 3h8l5 5v8l-5 5H8l-5-5V8zM8 12h8' },
  { name: 'target', codes: ['target_missing', 'target_wrong_side', 'target_close'], icon: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 12h.01' },
  { name: 'prices', codes: ['price_implausible'], icon: 'M12 3v18M7 21h10M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1M5 8l3 8a5 5 0 0 1-6 0zM19 8l3 8a5 5 0 0 1-6 0z' },
  { name: 'wording', codes: ['ambiguous'], icon: 'M17 5H3M21 12H8M21 19H8M3 12v7' },
  { name: 'reading', codes: ['low_confidence', 'media_not_read'], icon: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0' },
  { name: 'repeat', codes: ['duplicate', 'already_ended'], icon: 'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2' },
  { name: 'conflict', codes: ['conflict_direction', 'conflict_levels'], icon: 'M21 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M9 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0M13 6h3a2 2 0 0 1 2 2v7M11 18H8a2 2 0 0 1-2-2V9' },
  { name: 'edits', codes: ['edited'], icon: 'M12 20h9M16.4 3.6a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4z' },
  { name: 'age', codes: ['expired'], icon: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2' },
] as const;

export function answers(s: Signal): Answer[] {
  return CHECKS.map(({ codes }) => {
    const found = s.reasons.filter((r) => (codes as readonly string[]).includes(r.code));
    return found.some((r) => r.level === 'REJECT' || r.level === 'FIX') ? 'no' : found.some((r) => r.level === 'CONFIRM') ? 'ask' : 'yes';
  });
}

/** The reason that mattered most. */
export const why = (s: Signal) => (s.reasons.find((r) => r.level === 'REJECT') ?? s.reasons.find((r) => r.level === 'FIX') ?? s.reasons.find((r) => r.level === 'CONFIRM'))?.message ?? 'All checks passed.';

export type Mood = 'buy' | 'sell' | 'ask' | 'block' | 'refused' | 'over';
export const MOOD: Record<Mood, { text: string; color: string; block: string }> = {
  buy: { text: 'BUY', color: '#3ee6ff', block: 'bg-up text-ground' }, sell: { text: 'SELL', color: '#ff5a68', block: 'bg-down text-ground' },
  ask: { text: 'YOU DECIDE', color: '#ffb03b', block: 'bg-warn text-ground' }, block: { text: 'BLOCKED', color: '#ff5a68', block: 'border-2 border-down bg-down/15 text-down' },
  refused: { text: 'REJECTED', color: '#8fa3b0', block: 'bg-white/10 text-ink' },
  over: { text: 'ENDED', color: '#8fa3b0', block: 'bg-white/10 text-ink' },
};
export const moodOf = (s: Signal): Mood =>
  s.status === 'NEEDS_APPROVAL' ? 'ask' : s.status === 'REJECTED' ? (s.reasons.some((r) => r.code === 'rejected_by_user') ? 'refused' : 'block') : s.status === 'EXPIRED' || s.status === 'CANCELLED' || s.status === 'CLOSED' ? 'over' : s.direction === 'SELL' ? 'sell' : 'buy';
