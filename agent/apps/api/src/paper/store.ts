import { tidy, type LiveFigures, type Overview, type PaperCosts, type PaperPerformance, type PaperView, type Position, type WaitingOrder } from '@agent/shared';
import type { Queryable } from '../db/index.js';
import { exitPrice, money, profit, type Side } from './sim.js';

/** The trades of the current paper account. Rows without an account belong together too. */
export const CURRENT = '(SELECT id FROM paper_accounts WHERE ended_at IS NULL)';
/** A price older than this is not shown as current. */
const FRESH = "q.at > now() - interval '15 seconds'";

export interface PaperAccount { id: string; currency: string; startBalance: number; leverage: number; startedAt: Date; costs: PaperCosts }
export async function paperAccount(q: Queryable): Promise<PaperAccount | null> {
  const r = (await q.query('SELECT * FROM paper_accounts WHERE ended_at IS NULL')).rows[0];
  return r ? { id: r.id, currency: r.currency, startBalance: Number(r.start_balance), leverage: Number(r.leverage), startedAt: r.started_at,
    costs: { commissionPerLot: Number(r.commission_per_lot), slippagePct: Number(r.slippage_pct), chargeSwap: r.charge_swap } } : null;
}

export interface Figures extends LiveFigures { usedMargin: number }
/** Balance, equity and margin of the paper account, worked out from its trades. `fresh`: only count prices of the last seconds as shown prices. */
export async function paperFigures(q: Queryable): Promise<Figures> {
  const none: Overview['account'] = { environment: null, currency: null, balance: null, equity: null, freeMargin: null, dailyPnl: null };
  const a = await paperAccount(q);
  if (!a) return { account: none, positions: {}, usedMargin: 0 };
  const { rows: [sum] } = await q.query<{ n: string }>(`SELECT coalesce(sum(d.pnl + d.commission + d.swap), 0) AS n FROM deals d JOIN positions p ON p.id = d.position_id WHERE p.environment = 'PAPER' AND p.paper_account_id = $1`, [a.id]);
  const { rows } = await q.query<{ id: string; direction: Side; volume_open: string; entry_price: string; swap: string; tick_size: string; tick_value: string; bid: string | null; ask: string | null; fresh: boolean | null }>(
    `SELECT p.id, p.direction, p.volume_open, p.entry_price, p.swap, i.tick_size, i.tick_value, q.bid, q.ask, ${FRESH} AS fresh FROM positions p JOIN instruments i ON i.id = p.instrument_id LEFT JOIN quotes q ON q.instrument_id = i.id
     WHERE p.environment = 'PAPER' AND p.closed_at IS NULL AND p.paper_account_id = $1`, [a.id]);
  const balance = tidy(a.startBalance + Number(sum!.n));
  let floating = 0, usedMargin = 0;
  const positions: LiveFigures['positions'] = {};
  for (const r of rows) {
    const k = { tickSize: Number(r.tick_size), tickValue: Number(r.tick_value), minLot: 0, maxLot: null, lotStep: 0 }, volume = Number(r.volume_open), entry = Number(r.entry_price);
    // The last known price stands in for the equity while a market is closed.
    const price = r.bid === null ? null : exitPrice(r.direction, { bid: Number(r.bid), ask: Number(r.ask) });
    const pnl = price === null ? 0 : profit({ direction: r.direction, entry }, price, volume, k);
    floating += pnl + Number(r.swap);
    usedMargin += ((entry / k.tickSize) * k.tickValue * volume) / a.leverage;
    positions[r.id] = r.fresh ? { price, openPnl: money(pnl + Number(r.swap)) } : { price: null, openPnl: null };
  }
  const equity = money(balance + floating);
  const day = (await q.query<{ n: string }>("SELECT start_equity AS n FROM risk_days WHERE environment = 'PAPER' AND ends_at > now() AND paper_account_id = $1 ORDER BY ends_at DESC LIMIT 1", [a.id])).rows[0];
  return { account: { environment: 'PAPER', currency: a.currency, balance: money(balance), equity, freeMargin: money(equity - usedMargin), dailyPnl: day ? money(equity - Number(day.n)) : null }, positions, usedMargin };
}

export async function listPositions(q: Queryable, state: 'open' | 'closed', environment: 'PAPER' | 'DEMO' = 'PAPER'): Promise<Position[]> {
  const { rows } = await q.query<Position>(
    `SELECT p.id, p.environment, i.symbol, coalesce(i.name, i.symbol) AS name, i.broker = 'ESTIMATE' AS estimated, p.direction, p.volume_opened::float8 AS "volumeOpened", p.volume_open::float8 AS "volumeOpen",
            p.entry_price::float8 AS "entryPrice", p.stop_loss::float8 AS "stopLoss",
            CASE WHEN p.closed_at IS NULL OR o.id IS NULL THEN p.take_profit ELSE o.targets END::float8[] AS "takeProfit",
            p.realized_pnl::float8 AS "realizedPnl", NULL AS price, NULL AS "openPnl", p.opened_at AS "openedAt", p.closed_at AS "closedAt",
            (SELECT d.reason FROM deals d WHERE d.position_id = p.id AND d.kind = 'CLOSE' LIMIT 1) AS "closeReason", coalesce(e.raw->>'channel', s.source) AS source
     FROM positions p JOIN instruments i ON i.id = p.instrument_id LEFT JOIN orders o ON o.id = p.order_id LEFT JOIN signals s ON s.id = p.signal_id LEFT JOIN source_events e ON e.id = s.source_event_id
     WHERE p.environment = $2 AND (p.closed_at IS NULL) = $1 AND ($2 = 'DEMO' OR p.paper_account_id IS NOT DISTINCT FROM ${CURRENT})
     ORDER BY coalesce(p.closed_at, p.opened_at) DESC, p.id LIMIT 500`, [state === 'open', environment]);
  if (state === 'closed' || environment === 'DEMO') return rows;
  const { positions } = await paperFigures(q);
  return rows.map((p) => ({ ...p, ...positions[p.id] }));
}

export async function listOrders(q: Queryable): Promise<WaitingOrder[]> {
  const { rows } = await q.query<WaitingOrder>(
    `SELECT o.id, i.symbol, i.name, o.direction, o.type, o.volume::float8 AS volume, o.price::float8 AS price, o.stop_loss::float8 AS "stopLoss", o.targets::float8[] AS "takeProfit",
            o.created_at AS "createdAt", s.expires_at AS "expiresAt", (CASE WHEN ${FRESH} THEN CASE o.direction WHEN 'BUY' THEN q.ask ELSE q.bid END END)::float8 AS market
     FROM orders o JOIN instruments i ON i.id = o.instrument_id JOIN signals s ON s.id = o.signal_id LEFT JOIN quotes q ON q.instrument_id = i.id
     WHERE o.environment = 'PAPER' AND o.status = 'PENDING' ORDER BY o.created_at DESC`);
  return rows;
}

export async function paperView(q: Queryable): Promise<PaperView> {
  const a = await paperAccount(q);
  const { rows } = await q.query<{ name: string; net: string; risk: string | null; hours: string; commission: string; swap: string }>(
    `SELECT coalesce(i.name, i.symbol) AS name, p.realized_pnl AS net, c.risk_amount AS risk, extract(epoch FROM p.closed_at - p.opened_at) / 3600 AS hours,
            coalesce(d.commission, 0) AS commission, coalesce(d.swap, 0) AS swap
     FROM positions p JOIN instruments i ON i.id = p.instrument_id LEFT JOIN orders o ON o.id = p.order_id LEFT JOIN risk_checks c ON c.id = o.risk_check_id
     LEFT JOIN LATERAL (SELECT sum(commission) AS commission, sum(swap) AS swap FROM deals WHERE position_id = p.id) d ON true
     WHERE p.environment = 'PAPER' AND p.closed_at IS NOT NULL AND p.paper_account_id IS NOT DISTINCT FROM ${CURRENT} ORDER BY p.closed_at, p.id`);
  const { rows: [old] } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM paper_accounts WHERE ended_at IS NOT NULL');
  return {
    account: a && { currency: a.currency, startBalance: a.startBalance, leverage: a.leverage, startedAt: a.startedAt.toISOString(), costs: a.costs },
    performance: performanceOf(rows.map((r) => ({ name: r.name, net: Number(r.net), risk: r.risk === null ? null : Number(r.risk), hours: Number(r.hours), commission: Number(r.commission), swap: Number(r.swap) })), a?.startBalance ?? 0),
    earlier: old!.n,
  };
}

/** Closed trades, oldest first. */
export function performanceOf(trades: { name: string; net: number; risk: number | null; hours: number; commission: number; swap: number }[], startBalance: number): PaperPerformance {
  const sum = (n: number[]) => money(n.reduce((a, b) => a + b, 0)), mean = (n: number[]) => (n.length ? n.reduce((a, b) => a + b, 0) / n.length : null);
  const wins = trades.filter((t) => t.net > 0).map((t) => t.net), losses = trades.filter((t) => t.net < 0).map((t) => t.net);
  let balance = startBalance, top = startBalance, maxDrawdown = 0, maxDrawdownPct = 0;
  for (const t of trades) {
    balance += t.net;
    top = Math.max(top, balance);
    maxDrawdown = Math.max(maxDrawdown, money(top - balance));
    if (top > 0) maxDrawdownPct = Math.max(maxDrawdownPct, ((top - balance) / top) * 100);
  }
  const r = trades.filter((t) => t.risk !== null && t.risk > 0).map((t) => t.net / t.risk!);
  const averageWin = mean(wins), averageLoss = mean(losses);
  return {
    trades: trades.length, winning: wins.length, losing: losses.length, net: sum(trades.map((t) => t.net)),
    averageWin: averageWin && money(averageWin), averageLoss: averageLoss && money(averageLoss), profitFactor: losses.length ? sum(wins) / -sum(losses) : null,
    maxDrawdown, maxDrawdownPct, averageR: mean(r), averageHours: mean(trades.map((t) => t.hours)), commission: sum(trades.map((t) => t.commission)), swap: sum(trades.map((t) => t.swap)),
    markets: [...Map.groupBy(trades, (t) => t.name)].map(([name, list]) => ({ name, trades: list.length, winning: list.filter((t) => t.net > 0).length, net: sum(list.map((t) => t.net)) })).sort((a, b) => b.net - a.net),
  };
}
