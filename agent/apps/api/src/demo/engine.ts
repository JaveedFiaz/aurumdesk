import { tidy } from '@agent/shared';
import { z } from 'zod';
import { writeAudit, type AuditInput } from '../audit.js';
import type { Bus } from '../bus.js';
import { transaction, type Db, type Queryable } from '../db/index.js';
import { HttpError } from '../errors.js';
import { money, type Side } from '../paper/sim.js';
import { paperAccount } from '../paper/store.js';
import type { RiskEngine } from '../risk/engine.js';
import { getSettings } from '../settings.js';

/**
 * Copies the paper trades to the owner's Exness demo account. The paper engine decides, the risk engine checks every
 * order again with the demo account's own money, and the program on the PC carries it out in MetaTrader 5.
 *
 * An order is handed over exactly once. What happened to it is read from MetaTrader by the order's own mark, never
 * assumed, and it is never sent again. Changes to a trade are worked out from what MetaTrader reports at that moment.
 */

const text = z.string().max(300), num = z.number().finite(), ticket = z.string().regex(/^\d{1,20}$/), magic = z.number().int().positive();
export const tradingSchema = z.object({
  /** Fingerprint of the account. */
  key: z.string().regex(/^[0-9a-f]{16}$/),
  hedging: z.boolean(),
  /** Why MetaTrader does not accept orders from programs now, or null. */
  blocked: text.nullable(),
  equity: num, freeMargin: num,
  /** The agent's own open trades. Nothing else on the account is reported. */
  positions: z.array(z.object({ ticket, magic, volume: num, stop: num, target: num, price: num, profit: num, swap: num })).max(100),
  /** Everything known about the marks the agent asked for. `position` is null when MetaTrader has nothing with that mark. */
  trades: z.array(z.object({ magic, position: ticket.nullable(), deals: z.array(z.object({ ticket, side: z.enum(['IN', 'OUT']), volume: num, price: num, profit: num, costs: num, swap: num, reason: z.number().int(), t: num })).max(200) })).max(100),
  results: z.array(z.object({ id: z.string().max(80), status: z.enum(['DONE', 'REJECTED', 'UNCERTAIN', 'LATE']), message: text })).max(100),
}).strict();
export type TradingReport = z.infer<typeof tradingSchema>;

export type Command =
  | { id: string; kind: 'OPEN'; account: string; magic: number; symbol: string; side: Side; volume: number; stop: number; target: number; price: number; slip: number }
  | { id: string; kind: 'CLOSE'; account: string; magic: number; ticket: string; /** The volume it has now. Anything else means the order is out of date. */ has: number; volume: number }
  | { id: string; kind: 'MODIFY'; account: string; magic: number; ticket: string; stop: number; target: number };
export interface TradingWanted { find: { magic: number; position: string | null; known: number }[]; commands: Command[] }

/** An order that has not left the agent after this is dropped: its price has gone. */
const FRESH_MS = 10_000;
/** After this, an order MetaTrader knows nothing about never arrived. The program refuses orders older than 8 seconds. */
const LOST_MS = 120_000;
const AGAIN_MS = 10_000;
const REASONS: Record<number, string> = { 0: 'OWNER', 1: 'OWNER', 2: 'OWNER', 5: 'TARGET', 6: 'MARGIN' };

export class DemoEngine {
  private last: { at: number; report: TradingReport } | null = null;
  private readonly busy = new Map<string, number>();
  private readonly said = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly db: Db, private readonly bus: Bus, private readonly risk: RiskEngine) {}

  get report(): TradingReport | null { return this.last && Date.now() - this.last.at < 15_000 ? this.last.report : null; }

  /** Why the demo account cannot be traded now, or null. */
  problem(): string | null {
    const r = this.report;
    if (!r) return this.last === null ? 'Download the program for the PC again and open it. The earlier one can only read prices.' : 'MetaTrader 5 is not connected.';
    if (!r.hedging) return 'This demo account joins trades of one market together. Use an Exness MT5 demo account of the hedging type.';
    return r.blocked;
  }

  // ---- New trades, called while the paper trade opens -------------------

  /** Never fails the paper trade: whatever goes wrong here is logged and undone alone. */
  async follow(tx: Queryable, o: { signalId: string; version: number; instrumentId: string; symbol: string; name: string; direction: Side; targets: number[]; close?: number; quote: { bid: number; ask: number; at: Date; open: boolean } | null }, logs: AuditInput[]): Promise<void> {
    if (!(await getSettings(tx)).demoOrders) return;
    const what = `${o.direction.toLowerCase()} ${o.name}`, data = { signalId: o.signalId };
    const no = (why: string) => logs.push({ level: 'WARN', category: 'EXECUTION', event: 'DEMO_NOT_TRADED', message: `Demo: ${what} not traded. ${why}`, data });
    const problem = this.problem();
    if (problem) return void no(problem);
    if (!o.quote) return void no('The price reached the entry while MetaTrader was not connected.');
    await tx.query('SAVEPOINT demo');
    try {
      const r = this.report!, paper = (await paperAccount(tx))!, spread = o.quote.ask - o.quote.bid, slip = tidy(spread * Math.max(1, paper.costs.slippagePct / 100));
      const check = await this.risk.check(tx, {
        environment: 'DEMO', signalId: o.signalId, instrumentId: o.instrumentId, entryType: 'MARKET', ...(o.close !== undefined && { close: o.close }),
        account: { equity: r.equity, freeMargin: r.freeMargin, currency: paper.currency, leverage: paper.leverage },
        quote: { source: 'EXNESS', ...o.quote }, costs: { commissionPerLot: paper.costs.commissionPerLot, slippage: tidy(slip * 2) },
      });
      if (check.outcome !== 'PASS') no(check.checks.filter((c) => c.result !== 'ok').map((c) => c.message).join(' '));
      else {
        const { rows: [order] } = await tx.query<{ volume: string }>(
          `INSERT INTO orders (execution_key, environment, signal_id, signal_version, risk_check_id, instrument_id, direction, type, volume, price, stop_loss, take_profit, targets, status, account_key, broker_magic)
           VALUES ($1,'DEMO',$2,$3,$4,$5,$6,'MARKET',$7,$8,$9,$10,$11,'CREATED',$12, ('x' || substr(md5($1), 1, 12))::bit(48)::bigint + 1) RETURNING volume`,
          [`demo:${o.signalId}`, o.signalId, o.version, check.id, o.instrumentId, o.direction, check.volume, check.entry, check.stop, o.targets.at(-1), o.targets, r.key]);
        logs.push({ category: 'EXECUTION', event: 'DEMO_ORDER', message: `Demo: order to ${what}, ${Number(order!.volume)} lots, stop ${check.stop}`, data });
      }
      await tx.query('RELEASE SAVEPOINT demo');
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT demo');
      console.error('[demo]', e);
      no('It could not be checked because of an internal error.');
    }
  }

  // ---- What MetaTrader reports, and what it should do next --------------

  /** Before the prices are handled, so a trade that opens now is checked against today's figures of this account. */
  async hear(report: TradingReport): Promise<void> {
    this.last = { at: Date.now(), report };
    if ((await getSettings(this.db)).demoOrders) await this.risk.observe('DEMO', report.equity);
  }

  handle(report: TradingReport, clock: number): Promise<TradingWanted> {
    const run = this.queue.then(() => this.step(report, clock));
    this.queue = run.catch(() => {});
    return run;
  }

  private async step(r: TradingReport, clock: number): Promise<TradingWanted> {
    const logs: AuditInput[] = [], commands: Command[] = [];
    const settings = await getSettings(this.db);
    const out = await transaction(this.db, async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('aurumdesk-agent:demo'))");
      let changed = false;
      const { rows: orders } = await tx.query<Row>(`SELECT o.id, o.status, o.direction, o.volume::float8 AS volume, o.price::float8 AS price, o.stop_loss::float8 AS stop, o.targets::float8[] AS targets, o.broker_magic::float8 AS magic, o.signal_id AS "signalId", o.instrument_id AS "instrumentId",
          extract(epoch FROM clock_timestamp() - o.updated_at) * 1000 AS age, i.symbol, coalesce(i.name, i.symbol) AS name, i.tick_size::float8 AS tick, i.lot_step::float8 AS step, i.min_lot::float8 AS "minLot",
          p.id AS "positionId", p.broker_position_id AS ticket, p.volume_open::float8 AS "volumeOpen", p.stop_loss::float8 AS "shownStop", p.close_requested AS "closeRequested"
        FROM orders o JOIN instruments i ON i.id = o.instrument_id LEFT JOIN positions p ON p.order_id = o.id
        WHERE o.environment = 'DEMO' AND o.account_key = $1 AND (o.status IN ('CREATED','SUBMITTED','UNCERTAIN') OR p.closed_at IS NULL AND p.id IS NOT NULL) ORDER BY o.created_at`, [r.key]);

      for (const x of r.results) {
        const id = x.id.split(':')[0]!;
        // Without a clear answer a change is not repeated until MetaTrader had time to show what happened.
        if (x.status === 'UNCERTAIN') this.busy.set(id, Date.now() + 60_000);
        else if (x.status === 'DONE') this.busy.delete(id);
        const o = orders.find((y) => y.id === x.id);
        if (o && ['SUBMITTED', 'UNCERTAIN'].includes(o.status) && x.status !== 'DONE') {
          // Unknown stays unknown until MetaTrader shows a trade with this mark, or shows for long enough that there is none.
          o.status = x.status === 'UNCERTAIN' ? 'UNCERTAIN' : 'REJECTED';
          await tx.query('UPDATE orders SET status=$2, error=$3, updated_at = CASE WHEN $2 = \'UNCERTAIN\' THEN updated_at ELSE now() END WHERE id=$1', [o.id, o.status, x.message]);
          logs.push(x.status === 'UNCERTAIN'
            ? { level: 'WARN', category: 'EXECUTION', event: 'DEMO_UNCERTAIN', message: `Demo: no clear answer to the ${o.name} order. It is looked up, not sent again. ${x.message}`, data: { signalId: o.signalId } }
            : { level: 'WARN', category: 'EXECUTION', event: 'DEMO_REJECTED', message: `Demo: ${o.direction.toLowerCase()} ${o.name} was not carried out. ${x.message}`, data: { signalId: o.signalId } });
          changed = true;
        } else if (!o && x.status !== 'DONE') {
          const p = orders.find((y) => y.positionId && x.id.startsWith(y.positionId));
          if (p && this.said.get(p.positionId!) !== x.message) {
            this.said.set(p.positionId!, x.message);
            logs.push({ level: 'ERROR', category: 'EXECUTION', event: 'DEMO_CHANGE_FAILED', message: `Demo: a change to ${p.direction.toLowerCase()} ${p.name} did not work. The agent keeps trying. ${x.message}`, data: { signalId: p.signalId } });
          }
        }
      }

      for (const t of r.trades) {
        const o = orders.find((x) => x.magic === t.magic);
        if (!o) continue;
        if (t.position && t.deals.some((d) => d.side === 'IN')) changed = (await this.record(tx, o, t.position, t.deals, clock, logs)) || changed;
        else if (!t.position && ['SUBMITTED', 'UNCERTAIN'].includes(o.status) && o.age > LOST_MS) {
          o.status = 'CANCELLED';
          await tx.query("UPDATE orders SET status='CANCELLED', error='The order never reached the account.', updated_at=now() WHERE id=$1", [o.id]);
          logs.push({ level: 'WARN', category: 'EXECUTION', event: 'DEMO_REJECTED', message: `Demo: the order to ${o.direction.toLowerCase()} ${o.name} never reached the account`, data: { signalId: o.signalId } });
          changed = true;
        }
      }

      for (const o of orders) {
        if (o.status === 'CREATED') {
          const late = o.age > FRESH_MS, off = !settings.controls.newTradingEnabled || settings.controls.emergencyStop || !settings.demoOrders;
          o.status = late || off ? 'CANCELLED' : 'SUBMITTED';
          // Written down before it is handed over, so a crash can lose an order but never repeat one.
          await tx.query('UPDATE orders SET status=$2, error=$3, updated_at=now() WHERE id=$1', [o.id, o.status, late ? 'The PC did not fetch the order in time.' : off ? 'New trading was switched off.' : null]);
          if (o.status === 'SUBMITTED') commands.push({ id: o.id, kind: 'OPEN', account: r.key, magic: o.magic, symbol: o.symbol, side: o.direction, volume: o.volume, stop: o.stop, target: o.targets.at(-1)!, price: o.price, slip: tidy(Math.abs(o.price - o.stop) * settings.risk.maxEntryDriftPctOfStop / 100) });
          else logs.push({ level: 'WARN', category: 'EXECUTION', event: 'DEMO_REJECTED', message: `Demo: the order to ${o.direction.toLowerCase()} ${o.name} was dropped. ${late ? 'The PC did not fetch it in time.' : 'New trading was switched off.'}`, data: { signalId: o.signalId } });
          changed = true;
          continue;
        }
        const live = o.positionId && o.volumeOpen ? r.positions.find((p) => p.ticket === o.ticket && p.magic === o.magic) : undefined;
        // The stop as it stands in MetaTrader, also after it moved to the entry.
        if (live && live.stop > 0 && Math.abs(live.stop - (o.shownStop ?? 0)) > o.tick / 2) {
          await tx.query('UPDATE positions SET stop_loss=$2 WHERE id=$1', [o.positionId, live.stop]);
          changed = true;
        }
        if (!live || (this.busy.get(o.positionId!) ?? 0) > Date.now()) continue;
        const c = this.difference(o, live, await this.target(tx, o), r.key);
        if (c) { commands.push(c); this.busy.set(o.positionId!, Date.now() + AGAIN_MS); }
      }
      const written = [];
      for (const l of logs) written.push(await writeAudit(tx, l));
      const { rows: find } = await tx.query<TradingWanted['find'][number]>(`SELECT o.broker_magic::float8 AS magic, p.broker_position_id AS position, (SELECT count(*)::int FROM deals d WHERE d.position_id = p.id) AS known
        FROM orders o LEFT JOIN positions p ON p.order_id = o.id WHERE o.environment='DEMO' AND o.account_key = $1 AND (o.status IN ('SUBMITTED','UNCERTAIN') OR p.id IS NOT NULL AND p.closed_at IS NULL)`, [r.key]);
      return { changed, written, find };
    });
    for (const payload of out.written) this.bus.publish({ type: 'log', payload });
    if (out.changed) this.bus.publish({ type: 'trades' });
    return { find: out.find, commands };
  }

  /** The paper trade this one follows: how much of it is left, its stop and its last target. */
  private async target(tx: Queryable, o: Row): Promise<{ share: number; stop: number | null; target: number | null }> {
    if (o.closeRequested) return { share: 0, stop: null, target: null };
    const p = (await tx.query<{ share: number; stop: number; targets: number[] }>("SELECT (volume_open / volume_opened)::float8 AS share, stop_loss::float8 AS stop, take_profit::float8[] AS targets FROM positions WHERE environment='PAPER' AND signal_id=$1", [o.signalId])).rows[0];
    return p ? { share: p.share, stop: p.stop, target: p.targets.at(-1) ?? null } : { share: 0, stop: null, target: null };
  }

  private difference(o: Row, live: TradingReport['positions'][number], want: { share: number; stop: number | null; target: number | null }, account: string): Command | null {
    const base = { account, magic: o.magic, ticket: o.ticket! }, sign = o.direction === 'BUY' ? 1 : -1;
    // Rounded down to what the broker allows, but a trade that is still open keeps at least the smallest size.
    const keep = want.share <= 0 ? 0 : Math.max(o.minLot, tidy(Math.floor((o.volume * want.share) / o.step + 1e-6) * o.step));
    const less = tidy(live.volume - keep);
    if (less >= o.minLot - 1e-9) return { id: `${o.positionId}:close:${live.volume}`, kind: 'CLOSE', ...base, has: live.volume, volume: less };
    // A stop only ever moves closer, also when the owner moved it in MetaTrader.
    const stop = want.stop !== null && (live.stop === 0 || (want.stop - live.stop) * sign > o.tick / 2) ? want.stop : live.stop;
    const target = want.target ?? live.target;
    if (Math.abs(stop - live.stop) < o.tick / 2 && Math.abs(target - live.target) < o.tick / 2) return null;
    return { id: `${o.positionId}:modify`, kind: 'MODIFY', ...base, stop, target };
  }

  /** Stores what MetaTrader's own history says. Known deals are left alone. */
  private async record(tx: Queryable, o: Row, position: string, deals: TradingReport['trades'][number]['deals'], clock: number, logs: AuditInput[]): Promise<boolean> {
    const list = [...deals].sort((a, b) => a.t - b.t || Number(a.ticket) - Number(b.ticket)), ins = list.filter((d) => d.side === 'IN');
    const data = { signalId: o.signalId }, when = (t: number) => new Date(Math.min(t - clock, Date.now())), what = `${o.direction.toLowerCase()} ${o.name}`;
    const opened = tidy(ins.reduce((n, d) => n + d.volume, 0)), entry = tidy(ins.reduce((n, d) => n + d.volume * d.price, 0) / opened);
    if (!o.positionId) {
      const { rows: [p] } = await tx.query<{ id: string }>(
        `INSERT INTO positions (environment, order_id, signal_id, instrument_id, broker_position_id, direction, volume_opened, volume_open, entry_price, stop_loss, take_profit, opened_at) VALUES ('DEMO',$1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10) RETURNING id`,
        [o.id, o.signalId, o.instrumentId, position, o.direction, opened, entry, o.stop, o.targets, when(ins[0]!.t)]);
      await tx.query("UPDATE orders SET status='FILLED', broker_order_id=$2, error=NULL, updated_at=now() WHERE id=$1", [o.id, position]);
      Object.assign(o, { status: 'FILLED', positionId: p!.id, ticket: position, volumeOpen: opened, shownStop: o.stop, closeRequested: false });
      logs.push({ category: 'EXECUTION', event: 'DEMO_OPENED', message: `Demo: ${o.direction === 'BUY' ? 'bought' : 'sold'} ${opened} lots of ${o.name} at ${entry}, stop ${o.stop}`, data: { ...data, positionId: p!.id } });
    }
    let left = opened, any = false;
    for (const d of list) {
      if (d.side === 'OUT') left = Math.max(0, tidy(left - d.volume));
      const last = d.side === 'OUT' && left === 0;
      let reason = d.side === 'IN' ? 'SIGNAL' : REASONS[d.reason];
      if (d.reason === 4) reason = (d.price - entry) * (o.direction === 'BUY' ? 1 : -1) >= -o.tick ? 'BREAKEVEN' : 'STOP';
      // Closed by the agent: for the reason the paper trade gives, or because the owner pressed the button.
      reason ??= o.closeRequested ? 'OWNER' : (await tx.query<{ reason: string }>("SELECT d.reason FROM deals d JOIN positions p ON p.id = d.position_id WHERE p.environment='PAPER' AND p.signal_id=$1 AND d.kind <> 'OPEN' ORDER BY d.executed_at DESC LIMIT 1", [o.signalId])).rows[0]?.reason ?? 'MESSAGE';
      const { rowCount } = await tx.query(`INSERT INTO deals (position_id, order_id, broker_deal_id, kind, reason, volume, price, commission, swap, pnl, executed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (position_id, broker_deal_id) DO NOTHING`,
        [o.positionId, o.id, d.ticket, d.side === 'IN' ? 'OPEN' : last ? 'CLOSE' : 'PARTIAL_CLOSE', reason, d.volume, d.price, d.costs, d.swap, d.profit, when(d.t)]);
      if (!rowCount) continue;
      any = true;
      const { rows: [p] } = await tx.query<{ net: number; currency: string }>("UPDATE positions SET volume_open=$2, realized_pnl=realized_pnl+$3, closed_at=$4 WHERE id=$1 RETURNING realized_pnl::float8 AS net, coalesce((SELECT config->>'currency' FROM integrations WHERE id='EXNESS'), '') AS currency",
        [o.positionId, left, tidy(d.profit + d.costs + d.swap), last ? when(d.t) : null]);
      o.volumeOpen = left;
      if (d.side === 'OUT') logs.push({ category: 'EXECUTION', event: last ? 'DEMO_CLOSED' : 'DEMO_PARTLY_CLOSED', data: { ...data, positionId: o.positionId! },
        message: last ? `Demo: ${what} closed at ${d.price}. Result ${p!.net.toFixed(2)} ${p!.currency}` : `Demo: closed ${d.volume} lots of ${what} at ${d.price}. ${left} lots stay open` });
    }
    return any;
  }

  /** Prices and results of the open demo trades, as MetaTrader shows them. */
  async figures(q: Queryable = this.db): Promise<Record<string, { price: number; openPnl: number }>> {
    const r = this.report;
    if (!r?.positions.length) return {};
    const { rows } = await q.query<{ id: string; ticket: string }>("SELECT id, broker_position_id AS ticket FROM positions WHERE environment='DEMO' AND closed_at IS NULL");
    return Object.fromEntries(rows.flatMap((x) => { const p = r.positions.find((y) => y.ticket === x.ticket); return p ? [[x.id, { price: p.price, openPnl: money(p.profit + p.swap) }]] : []; }));
  }

  async close(positionId: string): Promise<void> {
    const { rowCount } = await this.db.query("UPDATE positions SET close_requested = true WHERE id=$1 AND environment='DEMO' AND closed_at IS NULL", [positionId]);
    if (!rowCount) throw new HttpError(409, 'This trade is no longer open.');
    this.bus.publish({ type: 'trades' });
  }

  /** Called when the owner switches demo orders on. Trades of an earlier account can no longer be followed. */
  async ready(): Promise<void> {
    const problem = this.problem();
    if (problem) throw new HttpError(409, problem);
    await this.risk.observe('DEMO', this.report!.equity);
    const { rowCount } = await this.db.query("UPDATE positions p SET volume_open=0, closed_at=now() FROM orders o WHERE o.id=p.order_id AND p.environment='DEMO' AND p.closed_at IS NULL AND o.account_key <> $1", [this.report!.key]);
    if (rowCount) this.bus.publish({ type: 'log', payload: await writeAudit(this.db, { level: 'WARN', category: 'EXECUTION', event: 'DEMO_ACCOUNT_CHANGED', message: `Another demo account is signed in. ${rowCount} open trade(s) of the earlier account are no longer followed. Their final results are not known` }) });
  }
}

interface Row {
  id: string; status: string; direction: Side; volume: number; price: number; stop: number; targets: number[]; magic: number; signalId: string; instrumentId: string; age: number;
  symbol: string; name: string; tick: number; step: number; minLot: number; positionId: string | null; ticket: string | null; volumeOpen: number | null; shownStop: number | null; closeRequested: boolean | null;
}
