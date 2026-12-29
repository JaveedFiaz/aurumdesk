import { createHmac, timingSafeEqual } from 'node:crypto';
import { PLAN_LENGTHS, planOf, type Candle, type ExnessLink, type Market, type MarketInterval, type MarketView, type PlanLength, type PlanView } from '@agent/shared';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Bus } from '../bus.js';
import type { Config } from '../config.js';
import { transaction, type Db } from '../db/index.js';
import { HttpError } from '../errors.js';
import { tradingSchema, type DemoEngine, type TradingWanted } from '../demo/engine.js';
import type { PaperEngine } from '../paper/engine.js';
import type { Replays } from '../paper/replay.js';
import { CANDLE_MS, candleLength, type CandleLength } from './candles.js';

/**
 * The price link is a small program on the owner's PC (bridge/exness_prices.py) that reads prices from MetaTrader 5 and
 * delivers them here, about twice a second. The answer says what to send next. It carries out orders on a demo account only, and the agent
 * never learns the account's number or password.
 */

/** Made from the key both sides already have in .env, so there is nothing to copy. It opens only this one address. */
export const linkToken = (config: Pick<Config, 'ENCRYPTION_KEY'>) => createHmac('sha256', Buffer.from(config.ENCRYPTION_KEY, 'base64')).update('exness-price-link').digest('hex');
export function isLinkToken(header: string | undefined, config: Pick<Config, 'ENCRYPTION_KEY'>): boolean {
  const given = Buffer.from(header ?? ''), right = Buffer.from(`Bearer ${linkToken(config)}`);
  return given.length === right.length && timingSafeEqual(given, right);
}

const price = z.number().positive().finite(), when = z.number().int().nonnegative(), symbol = z.string().min(1).max(64);
const length = z.enum(Object.keys(CANDLE_MS) as [CandleLength, ...CandleLength[]]);
const item = z.object({
  symbol, path: z.string().max(200), contractSize: z.number(), minLot: z.number(), maxLot: z.number(), lotStep: z.number(), tickSize: z.number(), tickValue: z.number(),
  digits: z.number().int(), stopTicks: z.number(), currency: z.string().max(16), tradable: z.boolean(),
  swap: z.object({ mode: z.number().int(), long: z.number(), short: z.number(), triple: z.number().int(), point: z.number() }),
});
const candle = z.tuple([when, price, price, price, price, z.number().nonnegative()]);
export const deliverySchema = z.union([
  z.object({ problem: z.string().min(1).max(300) }).strict(),
  z.object({
    account: z.object({ demo: z.boolean(), company: z.string().max(200), server: z.string().max(200), currency: z.string().regex(/^[A-Z]{3,4}$/), leverage: z.number(), balance: z.number() }),
    /** How far the broker's clock runs ahead of UTC, in milliseconds. */
    clock: z.number().int().min(-86_400_000).max(86_400_000),
    /** Every instrument of the account, sent once. */
    catalogue: z.array(item).max(5000).optional(),
    /** Contract details again, because the money value of a price step changes with exchange rates. */
    details: z.array(item).max(100).optional(),
    quotes: z.array(z.object({ symbol, bid: price, ask: price, t: when, open: z.boolean() })).max(100),
    ticks: z.array(z.object({ symbol, moves: z.array(z.tuple([when, price, price])).max(5000), more: z.boolean() })).max(100),
    candles: z.array(z.object({ symbol, length, list: z.array(candle).max(1000) })).max(100),
    /** The state of the demo account for orders. Missing from the first version of the program. */
    trading: tradingSchema.optional(),
    history: z.object({ id: z.uuid(), from: when, to: when, /** The last number is the spread. */ list: z.array(z.tuple([when, price, price, price, price, z.number().nonnegative()])).max(1500), error: z.string().max(200).nullable() }).optional(),
  }).strict(),
]);
export type Delivery = z.infer<typeof deliverySchema>;
type Item = z.infer<typeof item>;

export interface Wanted {
  catalogue: boolean;
  /** `after`: send every price move after this moment too, by the broker's clock. */
  prices: { symbol: string; after: number | null }[];
  candles: { symbol: string; length: CandleLength; count: number }[];
  history: { id: string; symbol: string; from: number; to: number } | null;
  trading: TradingWanted;
  /** Fetch and keep today's backup. */
  backup: boolean;
}
const NOTHING: Omit<Wanted, 'catalogue'> = { prices: [], candles: [], history: null, trading: { find: [], commands: [] }, backup: false };

const MARKETS: Omit<Market, 'candles' | 'exact'>[] = [
  { id: 'GOLD', name: 'Gold', instrument: 'XAUUSD' }, { id: 'BTC', name: 'Bitcoin', instrument: 'BTCUSD' }, { id: 'ETH', name: 'Ethereum', instrument: 'ETHUSD' }, { id: 'EUR', name: 'Euro', instrument: 'EURUSD' },
  { id: 'XAG', name: 'Silver', instrument: 'XAGUSD' }, { id: 'GBP', name: 'Pound', instrument: 'GBPUSD' }, { id: 'JPY', name: 'Yen', instrument: 'USDJPY' }, { id: 'OIL', name: 'US oil', instrument: 'USOIL' },
];
const SILENT_MS = 15_000;
/** Enough to move a chart back and to find areas. The program on the PC sends at most 1000 at once. */
const KEEP = 600, FULL_AT_ONCE = 8, PLAN_MS = 60_000;

/** "XAUUSDm" and "XAUUSD.r" are gold. "US500_x100" is something else and keeps its own name. */
export function plainName(s: string): string | null {
  return /^([A-Z0-9]{3,}?)(?:[a-z]{1,3}|[.#+-][a-zA-Z]{0,3})?$/.exec(s)?.[1] ?? null;
}

export class ExnessPrices {
  private account: Extract<Delivery, { account: object }>['account'] | null = null;
  private heardAt = 0;
  private problem = '';
  private savedAt = 0;
  private key: string | null = null;
  /** Set by the app. */
  onOtherAccount: () => Promise<void> = async () => {};
  private catalogueDone = false;
  private readonly ids = new Map<string, string>();
  private readonly held = new Map<string, Candle[]>();
  /** When a full set of candles was last asked for, and how long to wait before asking again. */
  private readonly asked = new Map<string, { at: number; wait: number }>();
  private plan: PlanView | null = null;
  private readonly watched = new Map<CandleLength, number>();
  private replays!: Replays;
  private paper!: PaperEngine;
  private demo!: DemoEngine;
  private backupDue: () => Promise<boolean> = async () => false;

  constructor(private readonly db: Db, private readonly bus: Bus) {}
  use(paper: PaperEngine, replays: Replays, demo: DemoEngine, backupDue: () => Promise<boolean>): void { Object.assign(this, { paper, replays, demo, backupDue }); }

  /** Says so once when the PC goes silent while it is needed. */
  watch(): () => void {
    let told = false;
    const timer = setInterval(() => {
      if (!this.heardAt || Date.now() - this.heardAt < 60_000) { told = false; return; }
      if (told || this.problem) return;
      told = true;
      this.db.query<{ needed: boolean }>("SELECT mode = 'DEMO_AUTO' AS needed FROM settings").then(async ({ rows }) => {
        if (rows[0]?.needed) await audit(this.db, this.bus, { level: 'WARN', category: 'BROKER', event: 'EXNESS_SILENT', message: 'The PC stopped sending prices. Check that it is on, and that MetaTrader 5 and the AurumDesk window are open' });
      }).catch((e: Error) => console.error('[exness]', e.message));
    }, 15_000);
    timer.unref();
    return () => clearInterval(timer);
  }

  get live(): boolean { return !this.problem && Date.now() - this.heardAt < SILENT_MS; }

  async receive(d: Delivery): Promise<Wanted> {
    const at = new Date();
    if ('problem' in d) { await this.report(d.problem); return { catalogue: false, ...NOTHING }; }
    // Checked here as well as in the program on the PC. A real account is refused even for reading prices.
    if (!d.account.demo) await this.refuse('MetaTrader 5 is signed in to a real account. Sign in to your Exness demo account instead.');
    if (!/exness/i.test(`${d.account.company} ${d.account.server}`)) await this.refuse(`MetaTrader 5 is signed in to ${d.account.company || 'another broker'}, not to Exness.`);
    // Another account can have other symbols and contracts.
    if (this.account && (this.account.server !== d.account.server || this.account.currency !== d.account.currency)) { this.catalogueDone = false; this.held.clear(); this.asked.clear(); this.plan = null; }
    this.account = d.account;
    if (d.trading && d.trading.key !== this.key) await this.anotherAccount(d.trading.key);
    if (d.catalogue) { await this.store(d.catalogue, true); this.catalogueDone = true; }
    if (d.details) await this.store(d.details, false);

    for (const c of d.candles) this.keep(c.symbol, c.length, c.list, d.clock);
    const paper = await this.paper.accountCurrency();
    if (paper && paper !== d.account.currency) await this.refuse(`The paper account is in ${paper}, but this demo account is in ${d.account.currency}. Use a demo account in ${paper}.`);
    const known = <T extends { symbol: string }>(list: T[]) => list.filter((x) => this.ids.has(x.symbol));
    if (this.catalogueDone) {
      if (d.trading) await this.demo.hear(d.trading);
      await this.paper.ensureAccount({ currency: d.account.currency, balance: d.account.balance, leverage: d.account.leverage });
      await this.paper.feed({
        clock: d.clock, behind: d.ticks.some((t) => t.more),
        quotes: known(d.quotes).filter((q) => q.ask >= q.bid).map((q) => ({ instrumentId: this.ids.get(q.symbol)!, bid: q.bid, ask: q.ask, open: q.open, at, t: q.t })),
        ticks: known(d.ticks).flatMap((x) => x.moves.filter((m) => m[2] >= m[1]).map(([t, bid, ask]) => ({ instrumentId: this.ids.get(x.symbol)!, t, bid, ask }))),
      });
      if (d.history) await this.replays.receive(d.history, d.clock);
    }
    this.heardAt = Date.now();
    await this.report('');
    // After the prices, so an order that was just decided goes out with this very answer.
    const trading = this.catalogueDone && d.trading ? await this.demo.handle(d.trading, d.clock) : NOTHING.trading;
    return { ...await this.wanted(d.clock), trading, backup: await this.backupDue() };
  }

  /** The day's figures and open trades belong to one account, so orders stop until the owner allows them for this one. */
  private async anotherAccount(key: string): Promise<void> {
    const { rows } = await this.db.query<{ before: string | null }>("UPDATE integrations i SET config = i.config || jsonb_build_object('key', $1::text) FROM (SELECT config->>'key' AS before FROM integrations WHERE id='EXNESS') o WHERE i.id='EXNESS' RETURNING o.before", [key]);
    this.key = key;
    if (rows[0]?.before && rows[0].before !== key) await this.onOtherAccount();
  }

  private async refuse(why: string): Promise<never> {
    this.account = null;
    this.catalogueDone = false;
    await this.report(why);
    throw new HttpError(422, why);
  }

  /** Saves the state every few seconds, and at once when it changes. */
  private async report(problem: string): Promise<void> {
    const changed = problem !== this.problem;
    this.problem = problem;
    if (!changed && Date.now() - this.savedAt < 5000) return;
    this.savedAt = Date.now();
    const status = problem ? 'DISCONNECTED' : 'CONNECTED', detail = problem || `Prices from ${this.account!.server}`;
    const { rows } = await this.db.query<{ before: string }>(`UPDATE integrations i SET status=$1, status_detail=$2, config=i.config || $3::jsonb, updated_at=now(), last_event_at=now() FROM (SELECT id, status AS before FROM integrations WHERE id='EXNESS' FOR UPDATE) o WHERE i.id=o.id RETURNING o.before`,
      [status, detail, this.account ? { server: this.account.server, currency: this.account.currency, leverage: this.account.leverage, balance: this.account.balance } : {}]);
    if (rows[0]?.before !== status || changed) {
      await audit(this.db, this.bus, { level: problem ? 'WARN' : 'INFO', category: 'BROKER', event: problem ? 'EXNESS_PROBLEM' : 'EXNESS_CONNECTED', message: problem ? `Exness prices stopped. ${problem}` : `Exness prices connected: ${this.account!.server}` });
      this.bus.publish({ type: 'sources' });
    }
  }

  private async store(items: Item[], complete: boolean): Promise<void> {
    const rows = await transaction(this.db, async (tx) => {
      const { rows } = await tx.query<{ id: string; symbol: string }>(
        `INSERT INTO instruments (broker, symbol, name, category, contract_size, min_lot, max_lot, lot_step, tick_size, tick_value, digits, min_stop_ticks, currency, tradable, specification, synced_at)
         SELECT 'EXNESS', x->>'symbol', x->>'name', x->>'path', nullif(greatest((x->>'contractSize')::numeric, 0), 0), nullif(greatest((x->>'minLot')::numeric, 0), 0), nullif(greatest((x->>'maxLot')::numeric, 0), 0), nullif(greatest((x->>'lotStep')::numeric, 0), 0), nullif(greatest((x->>'tickSize')::numeric, 0), 0), nullif(greatest((x->>'tickValue')::numeric, 0), 0),
                (x->>'digits')::int, (x->>'stopTicks')::numeric, x->>'currency', (x->>'tradable')::boolean, x, now() FROM jsonb_array_elements($1::jsonb) x
         ON CONFLICT (broker, symbol) DO UPDATE SET name=excluded.name, category=excluded.category, contract_size=excluded.contract_size, min_lot=excluded.min_lot, max_lot=excluded.max_lot, lot_step=excluded.lot_step,
           tick_size=excluded.tick_size, tick_value=coalesce(excluded.tick_value, instruments.tick_value), digits=excluded.digits, min_stop_ticks=excluded.min_stop_ticks, currency=excluded.currency, tradable=excluded.tradable, specification=excluded.specification, synced_at=now()
         RETURNING id, symbol`, [JSON.stringify(items.map((i) => ({ ...i, name: plainName(i.symbol) })))]);
      // What this account does not offer cannot be traded, whatever an earlier account had.
      if (complete) await tx.query("UPDATE instruments SET tradable = false WHERE broker = 'EXNESS' AND tradable AND symbol <> ALL($1)", [items.map((i) => i.symbol)]);
      return rows;
    });
    if (complete) this.ids.clear();
    for (const r of rows) this.ids.set(r.symbol, r.id);
  }

  // ---- What to send next ------------------------------------------------

  private async wanted(clock: number): Promise<Omit<Wanted, 'trading' | 'backup'>> {
    if (!this.catalogueDone) return { catalogue: true, ...NOTHING };
    const names = MARKETS.map((m) => m.instrument);
    const { rows: signals } = await this.db.query<{ instrument: string; timeframe: string | null; plan: boolean }>("SELECT DISTINCT instrument, timeframe, retest AND entry_type <> 'MARKET' AND status IN ('PENDING','APPROVED') AS plan FROM signals WHERE instrument IS NOT NULL AND status IN ('PENDING','NEEDS_APPROVAL','APPROVED','EXECUTED')");
    const { rows: list } = await this.db.query<{ id: string; symbol: string; name: string | null; cursor: string | null }>(
      `SELECT DISTINCT ON (coalesce(i.name, i.symbol)) i.id, i.symbol, i.name, q.cursor FROM instruments i LEFT JOIN quotes q ON q.instrument_id = i.id
       WHERE i.broker = 'EXNESS' AND i.tradable AND (i.name = ANY($1) OR i.symbol = ANY($1)) ORDER BY coalesce(i.name, i.symbol), i.symbol = i.name DESC, length(i.symbol), i.symbol`, [[...names, ...signals.map((s) => s.instrument)]]);
    const trading = await this.paper.held();
    // An open trade keeps its own symbol, also when that is no longer the first choice for its name.
    const extra = (await this.db.query<{ id: string; symbol: string; name: string | null; cursor: string | null }>("SELECT i.id, i.symbol, i.name, q.cursor FROM instruments i LEFT JOIN quotes q ON q.instrument_id = i.id WHERE i.id = ANY($1) AND NOT i.id = ANY($2)", [[...trading], list.map((x) => x.id)])).rows;
    const lengths = [...this.watched].filter(([, at]) => Date.now() - at < 30_000).map(([l]) => l);
    const candles = new Map<string, { symbol: string; length: CandleLength }>();
    const add = (symbol: string, length: CandleLength) => candles.set(`${symbol} ${length}`, { symbol, length });
    // What a waiting signal needs comes first.
    for (const x of list) {
      for (const s of signals) if (s.plan && [x.name, x.symbol].includes(s.instrument)) add(x.symbol, candleLength(s.timeframe));
    }
    for (const l of lengths) for (const x of list) if (names.includes(x.name ?? x.symbol)) add(x.symbol, l);
    let full = 0;
    const asking = [...candles.values()].map((c) => ({ ...c, count: this.missing(c.symbol, c.length) })).filter((c) => c.count < KEEP || full++ < FULL_AT_ONCE);
    for (const c of asking) if (c.count === KEEP) { const key = `${c.symbol} ${c.length}`; this.asked.set(key, { at: Date.now(), wait: Math.min(600_000, (this.asked.get(key)?.wait ?? 1000) * 2) }); }
    return {
      catalogue: false,
      prices: [...list, ...extra].filter((x) => this.ids.has(x.symbol)).map((x) => ({ symbol: x.symbol, after: trading.has(x.id) && x.cursor !== null ? Number(x.cursor) : null })),
      candles: asking,
      history: await this.replays.next(clock),
    };
  }

  // ---- Candles ----------------------------------------------------------

  private missing(symbol: string, length: CandleLength): number {
    const key = `${symbol} ${length}`, held = this.held.get(key), last = held?.at(-1)?.[0], asked = this.asked.get(key);
    if (!last) return KEEP;
    // MetaTrader first answers with the few candles it has and loads the rest meanwhile. A young market really has no more, so the wait grows.
    if (held!.length < KEEP && (!asked || Date.now() - asked.at >= asked.wait)) return KEEP;
    return Math.min(KEEP, Math.max(2, Math.ceil((Date.now() - last) / CANDLE_MS[length]) + 1));
  }

  private keep(symbol: string, length: CandleLength, list: Candle[], clock: number): void {
    if (!list.length) return;
    const key = `${symbol} ${length}`, next = list.map((c): Candle => [c[0] - clock, c[1], c[2], c[3], c[4], c[5]]).sort((a, b) => a[0] - b[0]);
    const before = (this.held.get(key) ?? []).filter((c) => c[0] < next[0]![0]);
    this.held.set(key, [...before, ...next].slice(-KEEP));
  }

  candles(symbol: string, length: CandleLength): Candle[] | null { return this.held.get(`${symbol} ${length}`) ?? null; }

  /** The markets for the dashboard, or null while the link is off or the candles are still loading. */
  async view(interval: MarketInterval): Promise<MarketView | null> {
    if (!this.live) return null;
    this.watched.set(interval, Date.now());
    const rows = await this.symbols();
    const markets = MARKETS.flatMap((m): Market[] => {
      const row = rows.find((r) => r.name === m.instrument), candles = row && this.candles(row.symbol, interval)?.slice(-120);
      return candles && candles.length > 1 ? [{ ...m, exact: true, candles }] : [];
    });
    return markets.length ? { source: 'EXNESS', interval, markets } : null;
  }

  private async symbols(): Promise<{ name: string; symbol: string }[]> {
    return (await this.db.query<{ name: string; symbol: string }>("SELECT DISTINCT ON (name) name, symbol FROM instruments WHERE broker='EXNESS' AND tradable AND name = ANY($1) ORDER BY name, symbol = name DESC, length(symbol), symbol", [MARKETS.map((m) => m.instrument)])).rows;
  }

  /** Candles before a moment, or null while the link is off. */
  async history(id: string, interval: MarketInterval, before: number): Promise<Candle[] | null> {
    if (!this.live) return null;
    const m = MARKETS.find((x) => x.id === id), row = m && (await this.symbols()).find((r) => r.name === m.instrument);
    if (!row) throw new HttpError(404, 'This market is not shown.');
    return (this.candles(row.symbol, interval) ?? []).filter((c) => c[0] < before).slice(-500);
  }

  /** The areas of every market, or null while the link is off. Empty while the candles are still on their way. Never mixed with prices from elsewhere. */
  async plans(): Promise<PlanView | null> {
    if (!this.live) return null;
    for (const l of PLAN_LENGTHS) this.watched.set(l, Date.now());
    if (this.plan && Date.now() - Date.parse(this.plan.at) < PLAN_MS) return this.plan;
    const rows = await this.symbols();
    const markets = MARKETS.flatMap((m) => {
      const row = rows.find((r) => r.name === m.instrument), sets = row && PLAN_LENGTHS.map((l) => this.candles(row.symbol, l));
      return sets?.every((c) => c && c.length > 20) ? [planOf({ ...m, exact: true }, Object.fromEntries(PLAN_LENGTHS.map((l, i) => [l, sets[i]!])) as Record<PlanLength, Candle[]>)] : [];
    });
    const view: PlanView = { source: 'EXNESS', at: new Date().toISOString(), markets };
    // Kept only when complete, so markets that are still loading appear soon.
    if (markets.length && markets.length === rows.length) this.plan = view;
    return view;
  }

  async status(): Promise<ExnessLink> {
    const { rows: [n] } = await this.db.query<{ n: number }>("SELECT count(*)::int AS n FROM instruments WHERE broker = 'EXNESS' AND tradable");
    const a = this.live ? this.account : null;
    return { state: this.live ? 'LIVE' : this.problem ? 'PROBLEM' : 'OFF', detail: this.live ? `Prices from ${a!.server}` : this.problem || 'Connect your PC in Settings.',
      server: a?.server ?? null, currency: a?.currency ?? null, leverage: a?.leverage ?? null, balance: a?.balance ?? null, instruments: n!.n,
      demo: { problem: this.demo.problem(), equity: a && this.demo.report ? this.demo.report.equity : null } };
  }
}
