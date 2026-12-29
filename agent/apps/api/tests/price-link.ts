import type { FastifyInstance } from 'fastify';
import { linkToken, type Wanted } from '../src/exness/link.js';
import { testConfig } from './helpers.js';

/** The broker's clock, two hours ahead of UTC. */
export const CLOCK = 7_200_000;
export const item = (symbol: string, o: object = {}) => ({
  symbol, path: 'Test', contractSize: 100, minLot: 0.01, maxLot: 50, lotStep: 0.01, tickSize: 0.01, tickValue: 1, digits: 2, stopTicks: 0, currency: 'USD', tradable: true,
  swap: { mode: 1, long: -30, short: 10, triple: 3, point: 0.01 }, ...o,
});
export const DEMO = { demo: true, company: 'Exness Technologies Ltd', server: 'Exness-MT5Trial9', currency: 'USD', leverage: 200, balance: 10_000 };

/** A STAND-IN for the price link on the PC, with invented prices. It speaks the real protocol to the real address. */
export class StandInLink {
  account: object = { ...DEMO };
  catalogue = [item('XAUUSDm'), item('BTCUSDm', { contractSize: 1, tickValue: 0.01 }), item('EURUSDm', { contractSize: 100_000, tickSize: 0.00001, digits: 5 })];
  open = true;
  wanted: Wanted = { catalogue: true, prices: [], candles: [], history: null, trading: { find: [], commands: [] }, backup: false };
  /** The state of the demo account. Null: the first version of the program, which had none. */
  trading: (() => object) | null = null;
  candles: Record<string, [number, number, number, number, number, number][]> = {};
  bars: [number, number, number, number, number, number][] = [];
  private prices: Record<string, { bid: number; ask: number; t: number }> = {};
  private moves: Record<string, [number, number, number][]> = {};
  private last = 0;
  constructor(private readonly app: () => FastifyInstance) {}

  /** The price moves now, or at `t` in UTC. Nothing is delivered yet. */
  price(symbol: string, bid: number, ask = bid + 0.2, t = Date.now()): this {
    this.last = Math.max(this.last + 1, t + CLOCK);
    this.prices[symbol] = { bid, ask, t: this.last };
    (this.moves[symbol] ??= []).push([this.last, bid, ask]);
    return this;
  }
  async post(payload: object, headers: Record<string, string> = {}) {
    const res = await this.app().inject({ method: 'POST', url: '/api/exness/prices', headers: { host: '127.0.0.1:4000', authorization: `Bearer ${linkToken(testConfig())}`, ...headers }, payload });
    return { status: res.statusCode, body: res.json() };
  }
  delivery(o: { more?: number } = {}) {
    const w = this.wanted;
    return {
      account: this.account, clock: CLOCK, ...(this.trading && { trading: this.trading() }), ...(w.catalogue && { catalogue: this.catalogue }),
      quotes: w.prices.filter((p) => this.prices[p.symbol]).map((p) => ({ symbol: p.symbol, ...this.prices[p.symbol]!, open: this.open })),
      ticks: w.prices.filter((p) => p.after !== null).map((p) => {
        const all = (this.moves[p.symbol] ?? []).filter((m) => m[0] > p.after!);
        return { symbol: p.symbol, moves: all.slice(0, o.more ?? 5000), more: all.length > (o.more ?? 5000) };
      }),
      candles: w.candles.map((c) => ({ symbol: c.symbol, length: c.length, list: (this.candles[`${c.symbol} ${c.length}`] ?? []).slice(-c.count).map((x) => [x[0] + CLOCK, ...x.slice(1)]) })),
      ...(w.history && { history: { id: w.history.id, from: w.history.from, to: w.history.to, error: null, list: this.bars.map((b) => [b[0] + CLOCK, ...b.slice(1)]).filter((b) => b[0]! >= w.history!.from && b[0]! < w.history!.to) } }),
    };
  }
  async deliver(o: { more?: number } = {}): Promise<Wanted> {
    const r = await this.post(this.delivery(o));
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    return (this.wanted = r.body);
  }
  /** Moves the price and delivers it. */
  async move(symbol: string, bid: number, ask?: number): Promise<void> { this.price(symbol, bid, ask); await this.deliver(); }
}
