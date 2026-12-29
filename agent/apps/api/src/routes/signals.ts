import { randomUUID } from 'node:crypto';
import { aiUpdateSchema, SIGNAL_STATUSES, signalEditSchema, SOURCES, type AiSettings } from '@agent/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import type { Bus } from '../bus.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { HttpError } from '../errors.js';
import { MAX_PICTURE_BYTES, PICTURE_TYPES, pictureType } from '../chart/read.js';
import { AiError, extractWithAi, type AiOptions } from '../signals/ai.js';
import { getAiOptions, getAiSettings, saveAiSettings, setAiStatus } from '../signals/ai-settings.js';
import type { SignalEngine } from '../signals/engine.js';
import { listApprovals, listMessages, listSignals, loadPicture, signalHistory } from '../signals/store.js';

const uuid = z.uuid();
const params = z.object({ id: uuid });
const query = z.object({
  source: z.enum(SOURCES).optional(),
  instrument: z.string().trim().toUpperCase().max(32).optional(),
  direction: z.enum(['BUY', 'SELL']).optional(),
  status: z.enum(SIGNAL_STATUSES).optional(),
  before: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const testMessage = z.object({ text: z.string().trim().min(1, 'Enter a message').max(4096) }).strict();
const approve = z.object({ version: z.number().int().optional(), edit: signalEditSchema.optional(), signalId: uuid.optional() }).strict();

interface Deps {
  config: Config; db: Db; bus: Bus; engine: SignalEngine;
  /** Wakes the worker. The worker also looks by itself every few seconds. */
  wake: () => void;
  aiBaseUrl?: string;
}

export function signalRoutes(app: FastifyInstance, { config, db, bus, engine, wake, aiBaseUrl }: Deps) {
  const viewer = { preHandler: requireRole('VIEWER') };
  const trader = { preHandler: requireRole('TRADER') };
  const owner = { preHandler: requireRole('OWNER') };

  app.get('/api/signals', viewer, async (req) => ({ signals: await listSignals(db, query.parse(req.query)) }));
  app.get('/api/signals/:id/history', viewer, async (req) => ({ events: await signalHistory(db, params.parse(req.params).id) }));
  app.get('/api/messages', viewer, async () => ({ messages: await listMessages(db, 100) }));

  /** A pasted message goes through exactly the same path as a real one, marked REPLAY. */
  app.post('/api/messages/test', trader, async (req) => {
    const { text } = testMessage.parse(req.body);
    const { id } = await engine.ingest({ source: 'REPLAY', channelId: 'test', externalId: randomUUID(), text, occurredAt: new Date() });
    wake();
    return { id };
  });

  app.addContentTypeParser(Object.values(PICTURE_TYPES), { parseAs: 'buffer', bodyLimit: MAX_PICTURE_BYTES }, (_req, body, done) => done(null, body));
  app.post('/api/messages/test-picture', { ...trader, bodyLimit: MAX_PICTURE_BYTES }, async (req) => {
    const { text } = z.object({ text: z.string().trim().max(4096).default('') }).parse(req.query);
    if (!Buffer.isBuffer(req.body) || !(await pictureType(req.body))) throw new HttpError(422, 'Choose a JPEG, PNG or WebP picture.');
    const { id } = await engine.ingest({ source: 'REPLAY', channelId: 'test', externalId: randomUUID(), text, occurredAt: new Date(), media: { type: 'photo' }, picture: req.body });
    wake();
    return { id };
  });

  app.get('/api/messages/:id/picture', viewer, async (req, reply) => {
    const picture = await loadPicture(db, params.parse(req.params).id);
    if (!picture) throw new HttpError(404, 'This message has no picture.');
    return reply.type(picture.type).header('content-disposition', 'inline').send(picture.bytes);
  });

  app.get('/api/approvals', viewer, async () => ({ approvals: await listApprovals(db) }));
  app.post('/api/approvals/:id/approve', trader, async (req) => {
    await engine.approve(params.parse(req.params).id, req.user!.id, approve.parse(req.body ?? {}));
    return { ok: true };
  });
  app.post('/api/approvals/:id/reject', trader, async (req) => {
    await engine.reject(params.parse(req.params).id, req.user!.id);
    return { ok: true };
  });

  app.get('/api/settings/ai', viewer, () => getAiSettings(db));

  /** Turning the AI on makes one small request, so a wrong key is found now and not during trading. */
  app.put('/api/settings/ai', owner, async (req): Promise<AiSettings> => {
    const next = aiUpdateSchema.parse(req.body);
    const current = await getAiSettings(db);
    const willHaveKey = next.apiKey === undefined ? current.hasKey : next.apiKey !== null;
    if (next.enabled && !willHaveKey) throw new HttpError(422, 'Add an API key to turn on the AI reader.');
    if (next.enabled) {
      const saved = next.apiKey ?? (await getAiOptions(db, config, true))!.apiKey;
      const options: AiOptions = { apiKey: saved, model: next.model, ...(aiBaseUrl && { baseURL: aiBaseUrl }) };
      try {
        await extractWithAi('Good morning everyone', options);
      } catch (e) {
        if (e instanceof AiError) throw new HttpError(422, `${e.message} Nothing was changed.`);
        throw e;
      }
    }
    await saveAiSettings(db, config, next);
    await setAiStatus(db, next.enabled ? 'CONNECTED' : 'NOT_CONFIGURED', next.enabled ? `Using ${next.model}` : 'Off. Messages are read by the built-in rules');
    await audit(db, bus, { category: 'SETTINGS', event: 'AI_CHANGED', message: next.enabled ? `AI reader on, using ${next.model}` : 'AI reader off', actorId: req.user!.id, data: { keyChanged: next.apiKey !== undefined } });
    return getAiSettings(db);
  });
}
