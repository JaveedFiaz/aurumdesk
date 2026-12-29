import { estimateSwitchSchema, paperCostsSchema, paperRestartSchema, priceCheckSchema } from '@agent/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth.js';
import type { Bus } from '../bus.js';
import type { Config } from '../config.js';
import type { DemoEngine } from '../demo/engine.js';
import { audit } from '../audit.js';
import type { SettingsService } from '../settings.js';
import type { Db } from '../db/index.js';
import type { Estimates } from '../estimate.js';
import { deliverySchema, type ExnessPrices } from '../exness/link.js';
import { priceProgram } from '../exness/program.js';
import type { PaperEngine } from '../paper/engine.js';
import type { Replays } from '../paper/replay.js';
import { listOrders, listPositions, paperView } from '../paper/store.js';

const byId = z.object({ id: z.uuid() });
/** The price link's own address. app.ts lets it in with the link's token instead of a signed-in user. */
export const LINK_PATH = '/api/exness/prices';

export function tradingRoutes(app: FastifyInstance, d: { config: Config; db: Db; bus: Bus; paper: PaperEngine; demo: DemoEngine; settings: SettingsService; exness: ExnessPrices; estimate: Estimates; replays: Replays }) {
  const viewer = { preHandler: requireRole('VIEWER') }, trader = { preHandler: requireRole('TRADER') }, owner = { preHandler: requireRole('OWNER') };

  // Large only while catching up after a pause. The rate limit would stop that too.
  app.post(LINK_PATH, { bodyLimit: 4 * 1024 * 1024, config: { rateLimit: false } }, (req) => d.exness.receive(deliverySchema.parse(req.body)));
  app.get('/api/exness', viewer, () => d.exness.status());
  // Holds the key for delivering prices, which opens nothing else. Only the owner gets it.
  app.get('/api/exness/program', owner, async (_req, reply) => reply.type('application/octet-stream').header('content-disposition', 'attachment; filename="exness-on.bat"').send(await priceProgram(d.config)));

  app.get('/api/positions', viewer, async (req) => {
    const { state, environment } = z.object({ state: z.enum(['open', 'closed']), environment: z.enum(['PAPER', 'DEMO']).default('PAPER') }).parse(req.query);
    const positions = await listPositions(d.db, state, environment), now = environment === 'DEMO' && state === 'open' ? await d.demo.figures() : {};
    return { positions: positions.map((p) => ({ ...p, ...now[p.id] })) };
  });
  app.put('/api/settings/demo-orders', owner, async (req) => {
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    if (enabled) await d.demo.ready();
    return d.settings.setDemoOrders(enabled, req.user!.id);
  });
  app.post('/api/positions/:id/close', trader, async (req) => {
    const { id } = byId.parse(req.params);
    const p = (await d.db.query<{ environment: string }>('SELECT environment FROM positions WHERE id=$1', [id])).rows[0];
    if (p?.environment !== 'DEMO') await d.paper.close(id, req.user!.id);
    else {
      await d.demo.close(id);
      await audit(d.db, d.bus, { category: 'EXECUTION', event: 'DEMO_CLOSE_REQUESTED', message: 'Demo trade: close requested', actorId: req.user!.id, data: { positionId: id } });
    }
    return { ok: true };
  });
  app.get('/api/orders', viewer, async () => ({ orders: await listOrders(d.db) }));
  app.post('/api/orders/:id/cancel', trader, async (req) => { await d.paper.cancelOrder(byId.parse(req.params).id, req.user!.id); return { ok: true }; });

  app.get('/api/paper', viewer, () => paperView(d.db));
  app.put('/api/paper/costs', owner, async (req) => { await d.paper.setCosts(paperCostsSchema.parse(req.body), req.user!.id); return paperView(d.db); });
  app.post('/api/paper/restart', owner, async (req) => { await d.paper.restart(paperRestartSchema.parse(req.body).balance, req.user!.id); return paperView(d.db); });

  app.get('/api/estimate', viewer, () => d.estimate.view());
  app.post('/api/estimate/check', owner, async (req) => { await d.estimate.compare(priceCheckSchema.parse(req.body), req.user!.id); return d.estimate.view(); });
  app.put('/api/estimate', owner, async (req) => { await d.estimate.turn(estimateSwitchSchema.parse(req.body), req.user!.id); return d.estimate.view(); });

  app.get('/api/replays', viewer, async () => ({ replays: await d.replays.list() }));
  app.post('/api/replays', trader, async (req) => {
    const { signalId, at } = z.object({ signalId: z.uuid(), at: z.iso.datetime().nullable() }).strict().parse(req.body);
    await d.replays.create(signalId, at === null ? null : new Date(at), req.user!.id);
    return { replays: await d.replays.list() };
  });
}
