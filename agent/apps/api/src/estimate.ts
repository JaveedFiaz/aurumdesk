import { tidy, USUAL_CONTRACTS, type Candle, type EstimateView, type MarketView } from '@agent/shared';
import { z } from 'zod';
import { audit } from './audit.js';
import type { Bus } from './bus.js';
import { transaction, type Db } from './db/index.js';
import { HttpError } from './errors.js';
import { CANDLE_MS, type CandleLength } from './exness/candles.js';
import type { ExnessPrices } from './exness/link.js';
import type { PaperEngine } from './paper/engine.js';

/**
 * Paper trading without the owner's PC. The owner types the price their Exness app shows, every day or few days. The difference to a
 * public price of the same market is then added to that public price. Measured results: docs/ESTIMATES.md.
 * Never used for the demo account, and never for a new trade while real Exness prices arrive.
 */
interface Reading { price: number; /** When the source last changed it. */ at: number }
interface Def { instrument: string; name: string; source: string; tick: number; /** Largest price range during a comparison, as a price. */ calm: number; /** How long a comparison stays good, from the measurements. */ validMs: number; read: (signal: AbortSignal) => Promise<Reading> }
interface Check { bid: number; ask: number; base: number; unsure: number; at: number }
interface State { readings: { price: number; t: number }[]; /** A sudden jump, until a second reading agrees. */ jump: number | null; last: Reading | null; heardAt: number; problem: string; check: Check | null; before: Check | null; id: string | null; candles: Map<CandleLength, Candle[]>; candleAt: number }

const HOUR = 3_600_000, CLOSED_MS = 60_000, STALE_MS = 10_000, WATCHED_MS = 60_000;
/** Readings, one a second, that a comparison looks at: the time it takes to look at the app and type. */
const COMPARE = 30, ENOUGH = 10;
const positive = z.coerce.number().positive().finite();
const book = z.object({ bidPrice: positive, askPrice: positive });
const spot = z.array(z.object({ ts: z.number(), spreadProfilePrices: z.array(z.object({ bid: positive, ask: positive })) })).min(1);

async function json(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal, redirect: 'error' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export class Estimates {
  private enabled = false;
  private loaded = false;
  private watchedAt = 0;
  private fedAt = 0;
  private readonly defs: Def[];
  private readonly state = new Map<string, State>();

  constructor(private readonly db: Db, private readonly bus: Bus, private readonly paper: PaperEngine, private readonly exness: ExnessPrices, urls: { gold: string; bitcoin: string }, private readonly everyMs = 1000) {
    this.defs = [
      { instrument: 'XAUUSD', name: 'Gold', source: 'the public price of real gold (Swissquote)', tick: 0.01, calm: 1.5, validMs: 72 * HOUR, read: async (signal) => {
        const list = spot.parse(await json(`${urls.gold}/public-quotes/bboquotes/instrument/XAU/USD`, signal));
        const mids = list.flatMap((x) => x.spreadProfilePrices.map((p) => (p.bid + p.ask) / 2)).sort((a, b) => a - b);
        if (!mids.length) throw new Error('No gold price');
        return { price: mids[Math.floor(mids.length / 2)]!, at: Math.max(...list.map((x) => x.ts)) };
      } },
      { instrument: 'BTCUSD', name: 'Bitcoin', source: 'Binance', tick: 0.01, calm: 60, validMs: 24 * HOUR, read: async (signal) => {
        const b = book.parse(await json(`${urls.bitcoin}/api/v3/ticker/bookTicker?symbol=BTCUSDT`, signal));
        return { price: (b.bidPrice + b.askPrice) / 2, at: Date.now() };
      } },
    ];
    for (const d of this.defs) this.state.set(d.instrument, { readings: [], jump: null, last: null, heardAt: 0, problem: '', check: null, before: null, id: null, candles: new Map(), candleAt: 0 });
  }

  start(): () => void {
    let stop = false, timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      const began = Date.now();
      try { await this.tick(); } catch (e) { if (!stop) console.error('[estimate]', (e as Error).message); }
      if (!stop) { timer = setTimeout(run, Math.max(0, this.everyMs - (Date.now() - began))); timer.unref(); }
    };
    void run();
    return () => { stop = true; clearTimeout(timer); };
  }

  private async load(): Promise<void> {
    this.enabled = (await this.db.query<{ on: boolean }>('SELECT estimate_prices AS on FROM settings')).rows[0]!.on;
    for (const d of this.defs) {
      const s = this.state.get(d.instrument)!;
      const { rows } = await this.db.query<{ bid: string; ask: string; base: string; unsure: string; checked_at: Date }>('SELECT * FROM price_checks WHERE instrument = $1 ORDER BY id DESC LIMIT 2', [d.instrument]);
      const [check, before] = rows.map((r): Check => ({ bid: Number(r.bid), ask: Number(r.ask), base: Number(r.base), unsure: Number(r.unsure), at: r.checked_at.getTime() }));
      s.check = check ?? null; s.before = before ?? null;
      s.id = (await this.db.query<{ id: string }>("SELECT id FROM instruments WHERE broker = 'ESTIMATE' AND symbol = $1", [d.instrument])).rows[0]?.id ?? null;
    }
    this.loaded = true;
  }

  private async tick(): Promise<void> {
    if (!this.loaded) await this.load();
    if (!this.enabled && Date.now() - this.watchedAt > WATCHED_MS) return;
    await Promise.all(this.defs.map(async (d) => {
      const s = this.state.get(d.instrument)!;
      try {
        const r = await d.read(AbortSignal.timeout(4000)), previous = s.last && Date.now() - s.heardAt < STALE_MS ? s.last.price : null;
        // One wrong number must not close a trade. A real jump is there again a second later.
        if (previous !== null && Math.abs(r.price / previous - 1) > 0.01 && (s.jump === null || Math.abs(r.price / s.jump - 1) > 0.01)) { s.jump = r.price; return; }
        s.jump = null; s.last = r; s.heardAt = Date.now(); s.problem = '';
        s.readings = [...s.readings.filter((x) => Date.now() - x.t < COMPARE * 2 * this.everyMs), { price: r.price, t: Date.now() }].slice(-COMPARE);
      } catch (e) {
        if (!s.problem) console.error('[estimate]', d.instrument, (e as Error).message);
        s.problem = 'The public price cannot be reached at the moment.';
      }
    }));
    if (this.enabled) await this.feed();
  }

  /** The estimated Exness price now, or null. */
  private quote(d: Def): { bid: number; ask: number; open: boolean } | null {
    const s = this.state.get(d.instrument)!;
    if (!s.check || !s.last || Date.now() - s.heardAt > STALE_MS) return null;
    const mid = s.last.price + (s.check.bid + s.check.ask) / 2 - s.check.base, half = (s.check.ask - s.check.bid) / 2, round = (n: number) => tidy(Math.round(n / d.tick) * d.tick);
    return { bid: round(mid - half), ask: round(mid + half), open: Date.now() - s.last.at < CLOSED_MS };
  }

  private async feed(): Promise<void> {
    const live = this.exness.live, now = Date.now(), held = await this.paper.held();
    const list = this.defs.flatMap((d) => {
      const s = this.state.get(d.instrument)!, q = s.id && s.heardAt > this.fedAt ? this.quote(d) : null;
      // Trades that began with estimates also end with them.
      if (!q || (live && !held.has(s.id!))) return [];
      if (q.open) this.keep(s, q.bid, now);
      return [{ instrumentId: s.id!, bid: q.bid, ask: q.ask, open: q.open, at: new Date(), t: now, ...(now - s.check!.at > d.validMs && { hold: `The last comparison of ${d.name} with your Exness app is too old. Compare it again in Settings.` }) }];
    });
    if (!list.length) return;
    await this.afterGap(list.filter((q) => q.open && held.has(q.instrumentId)).map((q) => q.instrumentId), now);
    this.fedAt = now;
    await this.paper.feed({ quotes: list, ticks: list.filter((q) => q.open).map(({ instrumentId, t, bid, ask }) => ({ instrumentId, t, bid, ask })), clock: 0, behind: false, estimate: { enter: !live } });
  }

  /** Nobody can tell what the price did while the agent slept, so the result of such a trade is marked in the log. */
  private async afterGap(ids: string[], now: number): Promise<void> {
    if (!ids.length || now - this.fedAt < 60_000) return;
    const { rows } = await this.db.query<{ name: string; at: Date }>("SELECT i.name, q.at FROM quotes q JOIN instruments i ON i.id = q.instrument_id WHERE i.id = ANY($1) AND q.at < now() - interval '1 minute'", [ids]);
    for (const r of rows) await audit(this.db, this.bus, { level: 'WARN', category: 'EXECUTION', event: 'PAPER_PRICES_MISSED', message: `Paper: no prices of ${r.name} for ${Math.round((now - r.at.getTime()) / 60_000)} minutes while a trade was open or waiting. Its stop, target or entry may have been missed, so do not rely on this result` });
  }

  // ---- Candles for signals that wait for a close and a retest ------------

  private keep(s: State, price: number, t: number): void {
    for (const [length, ms] of Object.entries(CANDLE_MS) as [CandleLength, number][]) {
      const start = Math.floor(t / ms) * ms, list = s.candles.get(length) ?? [], c = list.at(-1);
      if (c && c[0] === start) { c[2] = Math.max(c[2], price); c[3] = Math.min(c[3], price); c[4] = price; continue; }
      // Without prices up to its end, nobody knows where this candle closed.
      if (c && c[0] + ms - s.candleAt > 15_000) list.pop();
      s.candles.set(length, [...list, [start, price, price, price, price, 0] as Candle].slice(-200));
    }
    s.candleAt = t;
  }
  candles(symbol: string, length: CandleLength): Candle[] | null { return this.state.get(symbol)?.candles.get(length) ?? null; }

  /** Moves the public candles of the dashboard to the estimated Exness price. */
  shift(view: MarketView): MarketView {
    if (!this.enabled) return view;
    return { ...view, markets: view.markets.map((m) => {
      const d = this.defs.find((x) => x.instrument === m.instrument), q = d && this.quote(d), last = m.candles.at(-1);
      return q && last ? { ...m, name: d.name, exact: true, shift: tidy(Math.round((q.bid - last[4]) * 100) / 100) } : m;
    }) };
  }

  // ---- The owner --------------------------------------------------------

  async view(): Promise<EstimateView> {
    this.watchedAt = Date.now();
    if (!this.loaded) await this.load();
    const difference = (c: Check) => (c.bid + c.ask) / 2 - c.base, cents = (n: number) => Math.round(n * 100) / 100;
    return {
      enabled: this.enabled, exness: this.exness.live, needsBalance: (await this.paper.accountCurrency()) === null,
      markets: this.defs.map((d): EstimateView['markets'][number] => {
        const s = this.state.get(d.instrument)!, q = this.quote(d), c = s.check, b = s.before, closed = !!s.last && Date.now() - s.last.at >= CLOSED_MS;
        const [state, detail]: [EstimateView['markets'][number]['state'], string] =
          s.problem ? ['DOWN', s.problem]
          : closed ? ['CLOSED', 'The market is closed.']
          : c && Date.now() - c.at <= d.validMs ? (q ? ['OK', ''] : ['WAIT', 'Waiting for the next price.'])
          : s.readings.length < ENOUGH ? ['WAIT', 'Collecting prices for a few seconds.']
          : ['CHECK', c ? 'The last comparison is too old.' : 'Compare it with your Exness app once.'];
        return { instrument: d.instrument, name: d.name, source: d.source, state, detail, bid: q?.bid ?? null, ask: q?.ask ?? null,
          check: c && { bid: c.bid, ask: c.ask, difference: cents(difference(c)), unsure: cents(c.unsure), at: new Date(c.at).toISOString(), moved: b && { by: cents(difference(c) - difference(b)), hours: Math.round(((c.at - b.at) / HOUR) * 10) / 10 } } };
      }),
    };
  }

  async compare(o: { instrument: string; bid: number; ask: number }, actorId: string): Promise<void> {
    this.watchedAt = Date.now();
    if (!this.loaded) await this.load();
    const d = this.defs.find((x) => x.instrument === o.instrument);
    if (!d) throw new HttpError(404, 'This market cannot be estimated.');
    const s = this.state.get(d.instrument)!, prices = s.readings.map((r) => r.price).sort((a, b) => a - b);
    if (s.problem || !s.last || Date.now() - s.heardAt > STALE_MS) throw new HttpError(503, s.problem || 'The public price is not known yet. Try again in a few seconds.');
    if (Date.now() - s.last.at >= CLOSED_MS) throw new HttpError(409, `The ${d.name.toLowerCase()} market is closed. Compare when it is open.`);
    if (prices.length < ENOUGH) throw new HttpError(409, 'Collecting prices. Try again in ten seconds.');
    const base = prices[Math.floor(prices.length / 2)]!, range = prices.at(-1)! - prices[0]!, mid = (o.bid + o.ask) / 2;
    if (Math.abs(mid / base - 1) > 0.01) throw new HttpError(422, `${mid} is too far from the public ${d.name.toLowerCase()} price of about ${base.toFixed(2)}. Check the numbers and the market.`);
    if ((o.ask - o.bid) / mid > 0.005) throw new HttpError(422, 'The sell and buy prices are too far apart. Check the numbers.');
    if (range > d.calm) throw new HttpError(409, `The price moved ${range.toFixed(2)} in the last half minute, too much to compare. Look at the app again in a calmer moment.`);
    const { rows: [r] } = await this.db.query<{ at: Date }>('INSERT INTO price_checks (instrument, bid, ask, base, unsure, actor_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING checked_at AS at', [d.instrument, o.bid, o.ask, base, tidy(range / 2), actorId]);
    s.before = s.check;
    s.check = { ...o, base, unsure: range / 2, at: r!.at.getTime() };
    // Candles made with the earlier difference do not fit to the new prices.
    s.candles.clear();
    await audit(this.db, this.bus, { category: 'SETTINGS', event: 'PRICE_COMPARED', message: `${d.name} compared with the Exness app: difference ${(mid - base).toFixed(2)}, sure to ${(range / 2).toFixed(2)}`, actorId });
    this.bus.publish({ type: 'sources' });
  }

  async turn(o: { enabled: boolean; balance?: number }, actorId: string): Promise<void> {
    if (!this.loaded) await this.load();
    if (o.enabled === this.enabled) return;
    if (o.enabled) {
      if (!this.defs.some((d) => { const c = this.state.get(d.instrument)!.check; return c && Date.now() - c.at <= d.validMs; })) throw new HttpError(409, 'Compare at least one price with your Exness app first.');
      const currency = await this.paper.accountCurrency();
      if (currency === null && !o.balance) throw new HttpError(409, 'Enter the simulated money to start with.');
      if (currency !== null && currency !== 'USD') throw new HttpError(409, `The paper account is in ${currency}. Estimates work in USD only.`);
      if (currency === null) await this.paper.ensureAccount({ currency: 'USD', balance: o.balance!, leverage: 200 });
      for (const d of this.defs) {
        const k = USUAL_CONTRACTS[d.instrument]!;
        this.state.get(d.instrument)!.id = (await this.db.query<{ id: string }>(
          `INSERT INTO instruments (broker, symbol, name, category, min_lot, max_lot, lot_step, tick_size, tick_value, digits, min_stop_ticks, currency, tradable) VALUES ('ESTIMATE',$1,$1,'Estimated Exness price',$2,$3,$4,$5,$6,2,0,'USD',true)
           ON CONFLICT (broker, symbol) DO UPDATE SET tradable = true RETURNING id`, [d.instrument, k.minLot, k.maxLot, k.lotStep, k.tickSize, k.tickValue])).rows[0]!.id;
      }
    }
    await transaction(this.db, async (tx) => {
      if (!o.enabled && (await tx.query("SELECT 1 FROM positions p JOIN instruments i ON i.id = p.instrument_id WHERE i.broker = 'ESTIMATE' AND p.closed_at IS NULL UNION ALL SELECT 1 FROM orders o JOIN instruments i ON i.id = o.instrument_id WHERE i.broker = 'ESTIMATE' AND o.status = 'PENDING'")).rowCount) throw new HttpError(409, 'Close the open paper trades and waiting orders with estimated prices first. Without prices nobody would watch their stops.');
      await tx.query('UPDATE settings SET estimate_prices = $1, updated_at = now()', [o.enabled]);
    });
    this.enabled = o.enabled;
    await audit(this.db, this.bus, { level: 'WARN', category: 'SETTINGS', event: o.enabled ? 'ESTIMATES_ON' : 'ESTIMATES_OFF', message: o.enabled ? 'Paper trades now use estimated Exness prices while the PC is not connected' : 'Paper trades no longer use estimated prices', actorId });
    this.bus.publish({ type: 'sources' });
  }
}

/** For a hosting service that stops an agent without visitors. */
export function stayAwake(url: string): () => void {
  const timer = setInterval(() => { fetch(`${url}/api/health`, { signal: AbortSignal.timeout(20_000) }).catch((e: Error) => console.error('[awake]', e.message)); }, 10 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
