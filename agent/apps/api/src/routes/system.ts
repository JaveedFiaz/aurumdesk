import { LOG_CATEGORIES, LOG_LEVELS, MARKET_INTERVALS, riskConfigSchema, type Overview, type Position } from '@agent/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listAudit } from '../audit.js';
import { requireRole } from '../auth.js';
import type { Bus } from '../bus.js';
import type { Db } from '../db/index.js';
import { HttpError } from '../errors.js';
import type { MarketFeed } from '../market.js';
import { getSettings, type SettingsService } from '../settings.js';
import type { SignalEngine } from '../signals/engine.js';
import { checkInfrastructure, listIntegrations } from '../status.js';

const toggle = z.object({ enabled: z.boolean() }).strict();
const logQuery = z.object({
  level: z.enum(LOG_LEVELS).optional(),
  category: z.enum(LOG_CATEGORIES).optional(),
  before: z.string().regex(/^\d{1,18}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export function systemRoutes(app: FastifyInstance, d: { db: Db; bus: Bus; settings: SettingsService; market: MarketFeed; engine: SignalEngine; phoneUrl: string | null }) {
  const viewer = { preHandler: requireRole('VIEWER') };
  const trader = { preHandler: requireRole('TRADER') };
  const owner = { preHandler: requireRole('OWNER') };

  // Public on purpose (container health check), so it says nothing beyond up or down.
  app.get('/api/health', async (_req, reply) => {
    const parts = await checkInfrastructure(d.db, d.bus);
    const ok = parts.filter((p) => p.id !== 'worker').every((p) => p.state === 'UP');
    return reply.code(ok ? 200 : 503).send({ status: ok ? 'ok' : 'degraded' });
  });

  app.get('/api/overview', viewer, async (): Promise<Overview> => {
    const [settings, infrastructure, integrations, recent, trades, approvals, signals] = await Promise.all([
      getSettings(d.db),
      checkInfrastructure(d.db, d.bus),
      listIntegrations(d.db),
      listAudit(d.db, { limit: 12 }),
      // Paper and broker results are never added together. Paper is the first engine to exist (Phase 7).
      d.db.query<Overview['trades']>(
        `SELECT count(*) FILTER (WHERE closed_at IS NOT NULL)::int AS total,
                count(*) FILTER (WHERE closed_at IS NOT NULL AND realized_pnl > 0)::int AS winning,
                count(*) FILTER (WHERE closed_at IS NOT NULL AND realized_pnl < 0)::int AS losing,
                count(*) FILTER (WHERE closed_at IS NULL)::int AS "openPositions"
         FROM positions WHERE environment = 'PAPER'`),
      d.db.query<{ n: number }>('SELECT count(*)::int AS n FROM approvals WHERE decision IS NULL'),
      d.db.query<Overview['signals']>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'REJECTED' AND NOT status_reasons @> '[{"code":"rejected_by_user"}]')::int AS blocked FROM signals WHERE source <> 'REPLAY'`),
    ]);
    return {
      account: { environment: null, currency: null, balance: null, equity: null, freeMargin: null, dailyPnl: null },
      trades: trades.rows[0]!,
      signals: signals.rows[0]!,
      openApprovals: approvals.rows[0]!.n,
      settings,
      components: [...infrastructure, ...integrations],
      recent,
      phoneUrl: d.phoneUrl,
    };
  });

  // Paper only, like the totals in the overview.
  app.get('/api/positions', viewer, async (req) => {
    const { state } = z.object({ state: z.enum(['open', 'closed']) }).parse(req.query);
    const { rows } = await d.db.query<Position>(
      `SELECT p.id, p.environment, i.symbol, p.direction, p.volume_opened::float8 AS "volumeOpened", p.volume_open::float8 AS "volumeOpen",
              p.entry_price::float8 AS "entryPrice", p.stop_loss::float8 AS "stopLoss", p.take_profit::float8[] AS "takeProfit",
              p.realized_pnl::float8 AS "realizedPnl", p.opened_at AS "openedAt", p.closed_at AS "closedAt"
       FROM positions p JOIN instruments i ON i.id = p.instrument_id
       WHERE p.environment = 'PAPER' AND (p.closed_at IS NULL) = $1
       ORDER BY coalesce(p.closed_at, p.opened_at) DESC, p.id LIMIT 500`, [state === 'open']);
    return { positions: rows };
  });

  app.get('/api/market', viewer, (req) => d.market.view(z.object({ interval: z.enum(MARKET_INTERVALS).default('1m') }).parse(req.query).interval));

  app.get('/api/logs', viewer, async (req) => ({ logs: await listAudit(d.db, logQuery.parse(req.query)) }));

  app.get('/api/settings', viewer, () => getSettings(d.db));

  app.put('/api/settings/mode', owner, async (req) => {
    const { mode } = z.object({ mode: z.enum(['MONITORING', 'DEMO_AUTO', 'LIVE']) }).strict().parse(req.body);
    if (mode === 'LIVE') throw new HttpError(403, 'Live trading is not available in this software.');
    return d.settings.setMode(mode, req.user!.id);
  });

  app.put('/api/settings/risk', owner, async (req) => {
    const saved = await d.settings.setRisk(riskConfigSchema.parse(req.body), req.user!.id);
    await d.engine.recheck();
    return saved;
  });
  app.post('/api/controls/daily-lock/release', owner, (req) => d.settings.unlockDay(req.user!.id));

  app.put('/api/controls/monitoring', trader, (req) => d.settings.setMonitoring(toggle.parse(req.body).enabled, req.user!.id));
  app.put('/api/controls/new-trading', trader, (req) => d.settings.setNewTrading(toggle.parse(req.body).enabled, req.user!.id));
  // Anyone who can trade may stop; only the owner may release.
  app.post('/api/controls/emergency-stop', trader, (req) => d.settings.setEmergencyStop(true, req.user!.id));
  app.post('/api/controls/emergency-stop/release', owner, (req) => d.settings.setEmergencyStop(false, req.user!.id));
}
