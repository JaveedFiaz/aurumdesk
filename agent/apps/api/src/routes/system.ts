import { LOG_CATEGORIES, LOG_LEVELS, MARKET_INTERVALS, riskConfigSchema, type Overview } from '@agent/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listAudit } from '../audit.js';
import { requireRole } from '../auth.js';
import type { Bus } from '../bus.js';
import type { Db } from '../db/index.js';
import { HttpError } from '../errors.js';
import type { Estimates } from '../estimate.js';
import type { ExnessPrices } from '../exness/link.js';
import type { MarketFeed } from '../market.js';
import { CURRENT, paperFigures } from '../paper/store.js';
import { lossesToday } from '../risk/engine.js';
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

export function systemRoutes(app: FastifyInstance, d: { db: Db; bus: Bus; settings: SettingsService; market: MarketFeed; exness: ExnessPrices; estimate: Estimates; engine: SignalEngine; phoneUrl: string | null; hosted: boolean }) {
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
    const [losingToday, settings, infrastructure, integrations, recent, trades, approvals, signals, figures] = await Promise.all([
      lossesToday(d.db, 'PAPER', new Date()),
      getSettings(d.db),
      checkInfrastructure(d.db, d.bus),
      listIntegrations(d.db),
      listAudit(d.db, { limit: 12 }),
      // Paper and demo results are never added together. These are the paper ones.
      d.db.query<Omit<Overview['trades'], 'losingToday'>>(
        `SELECT count(*) FILTER (WHERE closed_at IS NOT NULL)::int AS total,
                count(*) FILTER (WHERE closed_at IS NOT NULL AND realized_pnl > 0)::int AS winning,
                count(*) FILTER (WHERE closed_at IS NOT NULL AND realized_pnl < 0)::int AS losing,
                count(*) FILTER (WHERE closed_at IS NULL)::int AS "openPositions"
         FROM positions WHERE environment = 'PAPER' AND paper_account_id IS NOT DISTINCT FROM ${CURRENT}`),
      d.db.query<{ n: number }>('SELECT count(*)::int AS n FROM approvals WHERE decision IS NULL'),
      d.db.query<Overview['signals']>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'REJECTED' AND NOT status_reasons @> '[{"code":"rejected_by_user"}]')::int AS blocked FROM signals WHERE source <> 'REPLAY'`),
      paperFigures(d.db),
    ]);
    return {
      account: figures.account,
      trades: { ...trades.rows[0]!, losingToday },
      signals: signals.rows[0]!,
      openApprovals: approvals.rows[0]!.n,
      settings,
      components: [...infrastructure, ...integrations],
      recent,
      phoneUrl: d.phoneUrl, hosted: d.hosted,
    };
  });

  app.get('/api/market', viewer, async (req) => {
    const { interval, tail } = z.object({ interval: z.enum(MARKET_INTERVALS).default('1m'), tail: z.coerce.number().int().min(2).max(120).optional() }).parse(req.query);
    const view = await d.exness.view(interval) ?? d.estimate.shift(await d.market.view(interval));
    // A dashboard that has the candles already only needs the newest ones.
    return tail ? { ...view, markets: view.markets.map((m) => ({ ...m, candles: m.candles.slice(-tail) })) } : view;
  });
  app.get('/api/market/history', viewer, async (req) => {
    const { id, interval, before } = z.object({ id: z.string().max(8), interval: z.enum(MARKET_INTERVALS), before: z.coerce.number().int().positive().max(8.64e15) }).parse(req.query);
    return { candles: await d.exness.history(id, interval, before) ?? await d.market.history(id, interval, before) };
  });
  app.get('/api/market/areas', viewer, async () => await d.exness.plans() ?? d.market.plans());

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
