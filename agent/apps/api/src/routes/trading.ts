import { paperCostsSchema, paperRestartSchema } from '@agent/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { deliverySchema, type ExnessPrices } from '../exness/link.js';
import { priceProgram } from '../exness/program.js';
import type { PaperEngine } from '../paper/engine.js';
import type { Replays } from '../paper/replay.js';
import { listOrders, listPositions, paperView } from '../paper/store.js';

const byId = z.object({ id: z.uuid() });
/** The price link's own address. app.ts lets it in with the link's token instead of a signed-in user. */
export const LINK_PATH = '/api/exness/prices';

export function tradingRoutes(app: FastifyInstance, d: { config: Config; db: Db; paper: PaperEngine; exness: ExnessPrices; replays: Replays }) {
  const viewer = { preHandler: requireRole('VIEWER') }, trader = { preHandler: requireRole('TRADER') }, owner = { preHandler: requireRole('OWNER') };

  // Large only while catching up after a pause. The rate limit would stop that too.
  app.post(LINK_PATH, { bodyLimit: 4 * 1024 * 1024, config: { rateLimit: false } }, (req) => d.exness.receive(deliverySchema.parse(req.body)));
  app.get('/api/exness', viewer, () => d.exness.status());
  // Holds the key for delivering prices, which opens nothing else. Only the owner gets it.
  app.get('/api/exness/program', owner, async (_req, reply) => reply.type('application/octet-stream').header('content-disposition', 'attachment; filename="exness-on.bat"').send(await priceProgram(d.config)));

  app.get('/api/positions', viewer, async (req) => ({ positions: await listPositions(d.db, z.object({ state: z.enum(['open', 'closed']) }).parse(req.query).state) }));
  app.post('/api/positions/:id/close', trader, async (req) => { await d.paper.close(byId.parse(req.params).id, req.user!.id); return { ok: true }; });
  app.get('/api/orders', viewer, async () => ({ orders: await listOrders(d.db) }));
  app.post('/api/orders/:id/cancel', trader, async (req) => { await d.paper.cancelOrder(byId.parse(req.params).id, req.user!.id); return { ok: true }; });

  app.get('/api/paper', viewer, () => paperView(d.db));
  app.put('/api/paper/costs', owner, async (req) => { await d.paper.setCosts(paperCostsSchema.parse(req.body), req.user!.id); return paperView(d.db); });
  app.post('/api/paper/restart', owner, async (req) => { await d.paper.restart(paperRestartSchema.parse(req.body).balance, req.user!.id); return paperView(d.db); });

  app.get('/api/replays', viewer, async () => ({ replays: await d.replays.list() }));
  app.post('/api/replays', trader, async (req) => {
    const { signalId, at } = z.object({ signalId: z.uuid(), at: z.iso.datetime().nullable() }).strict().parse(req.body);
    await d.replays.create(signalId, at === null ? null : new Date(at), req.user!.id);
    return { replays: await d.replays.list() };
  });
}
