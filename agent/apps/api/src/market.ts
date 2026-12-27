import { PLAN_LENGTHS, planOf, type Candle, type Market, type MarketInterval, type MarketView, type PlanLength, type PlanView } from '@agent/shared';
import { z } from 'zod';
import { HttpError } from './errors.js';

const MARKETS: (Omit<Market, 'candles'> & { symbol: string })[] = [
  { id: 'GOLD', name: 'Gold token', instrument: 'XAUUSD', exact: false, symbol: 'PAXGUSDT' },
  { id: 'BTC', name: 'Bitcoin', instrument: 'BTCUSD', exact: true, symbol: 'BTCUSDT' },
  { id: 'ETH', name: 'Ethereum', instrument: 'ETHUSD', exact: true, symbol: 'ETHUSDT' },
  { id: 'EUR', name: 'Euro', instrument: 'EURUSD', exact: true, symbol: 'EURUSDT' },
  { id: 'SOL', name: 'Solana', instrument: 'SOLUSD', exact: true, symbol: 'SOLUSDT' },
  { id: 'BNB', name: 'BNB', instrument: 'BNBUSD', exact: true, symbol: 'BNBUSDT' },
  { id: 'XRP', name: 'Ripple', instrument: 'XRPUSD', exact: true, symbol: 'XRPUSDT' },
  { id: 'ADA', name: 'Cardano', instrument: 'ADAUSD', exact: true, symbol: 'ADAUSDT' },
];
const KEEP = 120, PAGE = 500, PLAN_CANDLES = 300, PLAN_MS = 120_000;
/** Loaded again in full this often, so a missed candle cannot stay missing. */
const FULL_MS = 60_000;

const price = z.coerce.number().positive().finite();
const klines = z.array(z.tuple([z.number().int(), price, price, price, price, z.coerce.number().nonnegative().finite()]).rest(z.unknown())).min(1);

interface Held { view: MarketView | null; at: number; fullAt: number; failedAt: number; loading: Promise<MarketView> | null }

/**
 * Public prices from Binance's market data address, for watching only. Asks only while a dashboard asks,
 * and once for all of them. Nothing about the user or their signals is sent.
 */
export class MarketFeed {
  private held = new Map<MarketInterval, Held>();
  private plan: { view: PlanView | null; at: number; failedAt: number; loading: Promise<PlanView> | null } = { view: null, at: 0, failedAt: 0, loading: null };
  constructor(private url: string, private freshMs = 900, private retryMs = 5000) {}

  view(interval: MarketInterval): Promise<MarketView> {
    const h = this.held.get(interval) ?? { view: null, at: 0, fullAt: 0, failedAt: 0, loading: null };
    this.held.set(interval, h);
    if (h.loading) return h.loading;
    if (h.view && Date.now() - h.at < this.freshMs) return Promise.resolve(h.view);
    if (Date.now() - h.failedAt < this.retryMs) return Promise.reject(unreachable());
    h.loading = this.load(interval, h).finally(() => { h.loading = null; });
    return h.loading;
  }

  /** Older candles, for a chart that is moved back. */
  async history(id: string, interval: MarketInterval, before: number): Promise<Candle[]> {
    const m = MARKETS.find((x) => x.id === id);
    if (!m) throw new HttpError(404, 'This market is not shown.');
    try { return (await this.fetch(m.symbol, interval, PAGE, AbortSignal.timeout(8000), before - 1)).filter((c) => c[0] < before); }
    catch (e) { console.error('[market]', (e as Error).message); throw unreachable(); }
  }

  /** The areas of every market. Worked out once for all dashboards. */
  plans(): Promise<PlanView> {
    const p = this.plan;
    if (p.loading) return p.loading;
    if (p.view && Date.now() - p.at < PLAN_MS) return Promise.resolve(p.view);
    if (Date.now() - p.failedAt < this.retryMs) return Promise.reject(unreachable());
    p.loading = (async () => {
      try {
        const signal = AbortSignal.timeout(15_000), markets: PlanView['markets'] = [];
        // One market after the other, so a small server keeps answering meanwhile.
        for (const { symbol, ...m } of MARKETS) {
          const lists = await Promise.all(PLAN_LENGTHS.map((l) => this.fetch(symbol, l, PLAN_CANDLES, signal)));
          markets.push(planOf(m, Object.fromEntries(PLAN_LENGTHS.map((l, i) => [l, lists[i]!])) as Record<PlanLength, Candle[]>));
        }
        p.view = { source: 'BINANCE', at: new Date().toISOString(), markets }; p.at = Date.now();
        return p.view;
      } catch (e) { p.failedAt = Date.now(); console.error('[market]', (e as Error).message); throw unreachable(); }
      finally { p.loading = null; }
    })();
    return p.loading;
  }

  private async fetch(symbol: string, interval: MarketInterval, limit: number, signal: AbortSignal, end?: number): Promise<Candle[]> {
    const res = await fetch(`${this.url}/api/v3/klines?symbol=${symbol}&interval=${interval}${end === undefined ? '' : `&endTime=${end}`}&limit=${limit}`, { signal, redirect: 'error' });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${symbol}`);
    const list = await res.json();
    // Before the first day of a market there is nothing.
    return end !== undefined && Array.isArray(list) && !list.length ? [] : klines.parse(list).map(([t, o, hi, l, c, v]): Candle => [t, o, hi, l, c, v]);
  }

  private async load(interval: MarketInterval, h: Held): Promise<MarketView> {
    const started = Date.now();
    const old = started - h.fullAt < FULL_MS ? h.view : null;
    const signal = AbortSignal.timeout(6000);
    try {
      const markets = await Promise.all(MARKETS.map(async ({ symbol, ...m }): Promise<Market> => {
        const next = await this.fetch(symbol, interval, old ? 3 : KEEP, signal);
        const before = old?.markets.find((x) => x.id === m.id)?.candles.filter((k) => k[0] < next[0]![0]) ?? [];
        return { ...m, candles: [...before, ...next].slice(-KEEP) };
      }));
      h.view = { source: 'BINANCE', interval, markets };
      h.at = Date.now();
      if (!old) h.fullAt = started;
      return h.view;
    } catch (e) {
      h.failedAt = Date.now();
      console.error('[market]', (e as Error).message);
      throw unreachable();
    }
  }
}

const unreachable = () => new HttpError(502, 'Live prices cannot be reached. Trying again.');
