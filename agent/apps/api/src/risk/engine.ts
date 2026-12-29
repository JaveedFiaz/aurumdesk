import { transaction, type Db, type Queryable } from '../db/index.js';
import { getSettings, type SettingsService } from '../settings.js';
import { findSignals, levelsOf } from '../signals/store.js';
import { checkTrade, type Account, type Check, type Costs, type Decision, type Quote } from './gate.js';

export type Environment = 'PAPER' | 'DEMO';
const HOUR = 3_600_000;
/** Paper days belong to one paper account. $1 is the environment. */
const ACCOUNT = `CASE WHEN $1 = 'PAPER' THEN (SELECT id FROM paper_accounts WHERE ended_at IS NULL) END`;
/** Demo days belong to one demo account. */
const DEMO_ACCOUNT = `CASE WHEN $1 = 'DEMO' THEN (SELECT config->>'key' FROM integrations WHERE id = 'EXNESS') END`;
export const failing = (checks: Check[]) => checks.filter((c) => c.result !== 'ok').map((c) => `${c.id}:${c.result}`).join();

/** The next time the clock shows this hour, UTC. */
export function nextReset(now: Date, hourUtc: number): Date {
  const at = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc);
  return new Date(at > now.getTime() ? at : at + 24 * HOUR);
}

/** Orders that may still open a position. */
const ON_ITS_WAY = "('CREATED','SUBMITTED','UNCERTAIN','PENDING')";

export class RiskEngine {
  constructor(private readonly db: Db, private readonly settings: SettingsService) {}

  /**
   * Call with every new equity figure, and before each check. Starts the trading day and,
   * at the daily loss limit, switches new trading off until a person allows it again.
   */
  async observe(environment: Environment, equity: number, now = new Date()): Promise<{ locked: boolean }> {
    if (!Number.isFinite(equity)) throw new Error('Equity is not a number.');
    const { day, risk, lockedUntil } = await transaction(this.db, async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('aurumdesk-agent:risk-day'))");
      const { risk, controls } = await getSettings(tx);
      let day = await today(tx, environment, now);
      if (!day && equity > 0) {
        await tx.query(`INSERT INTO risk_days (environment, started_at, ends_at, start_equity, paper_account_id, account_key) VALUES ($1,$2,$3,$4,${ACCOUNT},${DEMO_ACCOUNT})`, [environment, now, nextReset(now, risk.dailyResetHourUtc), equity]);
        day = await today(tx, environment, now);
      }
      return { day, risk, lockedUntil: controls.dailyLockUntil };
    });
    if (lockedUntil) return { locked: true };
    const loss = day ? day.startEquity - equity : 0;
    // No equity at all is as bad as it gets, even on a day that never got a starting figure.
    if (equity > 0 && day && loss < (day.startEquity * risk.maxDailyLossPct) / 100) return { locked: false };
    await this.settings.lockDay(day?.endsAt ?? nextReset(now, risk.dailyResetHourUtc), { environment, startEquity: day?.startEquity ?? null, equity, loss, limitPct: risk.maxDailyLossPct });
    return { locked: true };
  }

  /**
   * Checks one signal against live figures and records the result for good. Run it in the transaction
   * that creates the order: checks wait for each other, so two trades cannot use the same budget.
   */
  async check(tx: Queryable, o: { environment: Environment; signalId: string; instrumentId: string; account: Account; quote: Quote; costs: Costs; now?: Date; /** For a retest the entry has become a limit order. For the demo account it is always a trade at the market. */ entryType?: 'LIMIT' | 'MARKET'; /** The candle close that starts the trade. The price may not have moved far from it. */ close?: number }): Promise<Decision & { id: string }> {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('aurumdesk-agent:risk'))");
    await tx.query('SELECT 1 FROM settings FOR SHARE');
    const { risk, controls } = await getSettings(tx);
    const now = o.now ?? new Date();
    const s = (await findSignals(tx, 's.id = $1', [o.signalId]))[0];
    if (!s) throw new Error('The signal does not exist.');
    if (o.environment === 'DEMO' && s.source === 'REPLAY') throw new Error('Test messages are never traded on the demo account.');
    const spec = (await tx.query<{ broker: string; symbol: string; tick_size: string | null; tick_value: string | null; min_lot: string | null; max_lot: string | null; lot_step: string | null; min_stop_ticks: string | null; tradable: boolean }>(
      'SELECT * FROM instruments WHERE id = $1', [o.instrumentId])).rows[0];
    if (!spec) throw new Error('The instrument does not exist.');
    if (spec.broker !== o.quote.source || (spec.broker !== 'EXNESS' && !(spec.broker === 'ESTIMATE' && o.environment === 'PAPER'))) throw new Error('Only Exness instruments can be traded.');
    const num = (v: string | null) => (v === null ? NaN : Number(v)); // NaN is refused by the gate.

    const day = await today(tx, o.environment, now);
    const realized = day && Number((await tx.query<{ n: string }>(
      `SELECT coalesce(sum(d.pnl + d.commission + d.swap), 0) AS n FROM deals d JOIN positions p ON p.id = d.position_id WHERE p.environment = $1 AND d.executed_at >= $2`,
      [o.environment, day.startedAt])).rows[0]!.n);
    // A position counts from its entry to its stop. An order counts with the risk it was checked for.
    const { rows: open } = await tx.query<{ risk: string | null; exposure: string | null }>(
      `SELECT CASE WHEN stop_loss IS NULL THEN NULL -- greatest() would turn a missing stop into no risk
                   ELSE greatest(0, CASE direction WHEN 'BUY' THEN entry_price - stop_loss ELSE stop_loss - entry_price END) END * volume_open * i.tick_value / i.tick_size AS risk,
              entry_price * volume_open * i.tick_value / i.tick_size AS exposure
         FROM positions p JOIN instruments i ON i.id = p.instrument_id WHERE p.environment = $1 AND p.closed_at IS NULL
       UNION ALL
       SELECT c.risk_amount, (c.checks->>'entry')::numeric * o.volume * i.tick_value / i.tick_size
         FROM orders o JOIN instruments i ON i.id = o.instrument_id LEFT JOIN risk_checks c ON c.id = o.risk_check_id WHERE o.environment = $1 AND o.status IN ${ON_ITS_WAY}`, [o.environment]);
    const used = (await tx.query("SELECT 1 FROM orders WHERE signal_id = $1 AND environment = $2 AND status NOT IN ('REJECTED','CANCELLED') LIMIT 1", [s.id, o.environment])).rowCount! > 0;

    const decision = checkTrade({
      signal: { ...levelsOf(s), ...(o.entryType && { entryType: o.entryType }), ...(o.close !== undefined && { entryMin: o.close, entryMax: o.close }), status: s.status, expiresAt: s.expiresAt ? new Date(s.expiresAt) : null, reasons: s.reasons.map((r) => r.code) }, controls, risk, account: o.account, quote: o.quote, costs: o.costs, used, now, losses: await lossesToday(tx, o.environment, now), paper: o.environment === 'PAPER',
      contract: { tickSize: num(spec.tick_size), tickValue: num(spec.tick_value), minLot: num(spec.min_lot), maxLot: spec.max_lot === null ? null : Number(spec.max_lot), lotStep: num(spec.lot_step), minStopTicks: Number(spec.min_stop_ticks ?? 0), tradable: spec.tradable },
      day: day && { startEquity: day.startEquity, realized: realized! },
      open: open.map((x) => ({ risk: x.risk === null ? null : Number(x.risk), exposure: num(x.exposure) })),
    });
    if (decision.outcome !== 'PASS') {
      // A waiting signal is checked every few seconds. The same answer is recorded once.
      const last = (await tx.query<{ id: string; rules: Check[] }>("SELECT id, checks->'rules' AS rules FROM risk_checks WHERE signal_id = $1 AND environment = $2 AND NOT passed AND risk = $3 ORDER BY created_at DESC LIMIT 1", [s.id, o.environment, JSON.stringify(risk)])).rows[0];
      if (last && failing(last.rules) === failing(decision.checks)) return { ...decision, id: last.id };
    }
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO risk_checks (signal_id, passed, checks, risk, volume, environment, instrument_id, direction, stop_loss, risk_amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [s.id, decision.outcome === 'PASS', { outcome: decision.outcome, entry: decision.entry, rules: decision.checks, account: o.account, quote: o.quote, costs: o.costs }, risk,
        decision.volume, o.environment, o.instrumentId, s.direction, decision.stop, decision.risk]);
    return { ...decision, id: rows[0]!.id };
  }
}

/** Trades that ended with a loss since the trading day began. One stopped at its entry only cost its fees and does not count. */
export async function lossesToday(q: Queryable, environment: Environment, now: Date): Promise<number> {
  const day = await today(q, environment, now);
  if (!day) return 0;
  return (await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM positions WHERE environment = $1 AND closed_at >= $2 AND realized_pnl < 0
       AND NOT coalesce(CASE direction WHEN 'BUY' THEN stop_loss >= entry_price ELSE stop_loss <= entry_price END, false)`, [environment, day.startedAt])).rows[0]!.n;
}

export async function today(q: Queryable, environment: Environment, now: Date): Promise<{ startedAt: Date; endsAt: Date; startEquity: number } | null> {
  const row = (await q.query<{ started_at: Date; ends_at: Date; start_equity: string }>(
    `SELECT * FROM risk_days WHERE environment = $1 AND ends_at > $2 AND paper_account_id IS NOT DISTINCT FROM ${ACCOUNT} AND account_key IS NOT DISTINCT FROM ${DEMO_ACCOUNT} ORDER BY ends_at DESC LIMIT 1`, [environment, now])).rows[0];
  return row ? { startedAt: row.started_at, endsAt: row.ends_at, startEquity: Number(row.start_equity) } : null;
}
