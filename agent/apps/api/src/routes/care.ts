import { timingSafeEqual, createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { deviceSchema, type Alerts } from '../alerts.js';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import { makeBackup, restoreBackup, type Backups } from '../backup.js';
import type { Bus } from '../bus.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { HttpError } from '../errors.js';

/** The program on the PC fetches the daily backup here with its own key. The file is encrypted, so that key does not open it. */
export const BACKUP_PATH = '/api/exness/backup';
const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** Backups and alerts. */
export function careRoutes(app: FastifyInstance, d: { config: Config; db: Db; bus: Bus; alerts: Alerts; backups: Backups; /** After a restore, everything held in memory is out of date. */ restart: () => void }) {
  const viewer = { preHandler: requireRole('VIEWER') }, owner = { preHandler: requireRole('OWNER') };
  const limited = { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } };

  const send = (reply: FastifyReply, where: 'PC' | 'DOWNLOAD', actorId: string | null) => reply.type('application/octet-stream')
    .header('content-disposition', `attachment; filename="aurumdesk-${new Date().toISOString().slice(0, 10)}.backup"`)
    .send(makeBackup(d.db, d.config.ENCRYPTION_KEY, async () => {
      d.backups.made();
      await audit(d.db, d.bus, { category: 'SYSTEM', event: 'BACKUP_MADE', message: where === 'PC' ? 'Backup saved on the PC' : 'Backup downloaded', actorId, data: { where } });
    }));
  app.get(BACKUP_PATH, limited, (_req, reply) => send(reply, 'PC', null));
  app.get('/api/backup/file', { ...owner, ...limited }, (req, reply) => send(reply, 'DOWNLOAD', req.user!.id));
  app.get('/api/backup', viewer, async () => ({ last: await d.backups.last() }));

  // Only for an agent without an owner, and only for the holder of the setup link. It is what comes after the owner's account is lost.
  void app.register(async (own) => {
    own.addContentTypeParser('application/octet-stream', (_req, body, done) => done(null, body));
    own.post('/api/backup/restore', { ...limited, bodyLimit: 1024 ** 3 }, async (req) => {
      if (d.config.SETUP_CODE && !same(String(req.headers['x-setup-code'] ?? ''), d.config.SETUP_CODE)) throw new HttpError(403, 'Open the complete setup link you were given. This address alone cannot load a backup.');
      if ((await d.db.query('SELECT 1 FROM users LIMIT 1')).rowCount) throw new HttpError(409, 'This agent already has an owner. A backup can only be loaded into an empty one.');
      if (!req.body || typeof (req.body as Readable).pipe !== 'function') throw new HttpError(400, 'Choose a backup file.');
      const out = await restoreBackup(d.db, d.config.ENCRYPTION_KEY, req.body as Readable);
      d.bus.publish({ type: 'telegram' });
      setTimeout(d.restart, 500).unref();
      return out;
    });
  });

  app.get('/api/alerts', viewer, async (req) => ({ key: await d.alerts.publicKey(), devices: await d.alerts.list(req.user!.id) }));
  app.post('/api/alerts/devices', viewer, async (req) => { await d.alerts.add(req.user!.id, deviceSchema.parse(req.body)); return { devices: await d.alerts.list(req.user!.id) }; });
  app.post('/api/alerts/devices/:id/remove', viewer, async (req) => { await d.alerts.remove(req.user!.id, z.object({ id: z.uuid() }).parse(req.params).id); return { devices: await d.alerts.list(req.user!.id) }; });
  app.post('/api/alerts/test', { ...viewer, ...limited }, async (req) => ({ sent: await d.alerts.toAll({ title: 'AurumDesk', body: 'Alerts work on this device.', tag: 'test', url: '/settings/' }, req.user!.id) }));
}
