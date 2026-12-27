import type { ChartPlan, StreamAnswer, YouTubeSource } from '@agent/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import type { Bus } from '../bus.js';
import { named, pictureType } from '../chart/read.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { HttpError } from '../errors.js';
import type { SignalEngine } from '../signals/engine.js';
import { YouTubeApi, YouTubeError } from '../youtube/api.js';
import { openKey, readYouTube, removeYouTube, saveChannels, saveKey, youtubeSource, type SavedChannel } from '../youtube/store.js';
import { StreamWatch, type Stream } from '../youtube/watch.js';

const MAX_CHANNELS = 3;
const price = z.number().positive().finite();
const plan = z.object({ direction: z.enum(['BUY', 'SELL']), entry: price, stop: price, target: price, measured: z.array(z.enum(['entry', 'stop', 'target'])).max(3), lines: z.array(z.number()).max(20) })
  .refine((p) => (p.direction === 'BUY' ? p.stop < p.entry && p.entry < p.target : p.stop > p.entry && p.entry > p.target), 'The prices do not fit the direction.') satisfies z.ZodType<ChartPlan>;
const lines = z.array(z.string().max(300)).max(200), channelId = z.string().max(40).nullable();
const OTHER: Stream = { id: 'stream', title: 'Live stream', market: null, auto: false };

/** Streams on YouTube: whether they are live, and what the owner's own browser shares of them. The agent never loads a video. */
export function streamRoutes(app: FastifyInstance, { config, db, bus, engine, wake }: { config: Config; db: Db; bus: Bus; engine: SignalEngine; wake: () => void }) {
  const viewer = { preHandler: requireRole('VIEWER') }, trader = { preHandler: requireRole('TRADER') }, owner = { preHandler: requireRole('OWNER') };
  const watches = new Map<string, StreamWatch>();
  app.addHook('onClose', async () => watches.forEach((w) => w.close()));

  const changed = async (): Promise<YouTubeSource> => { bus.publish({ type: 'youtube' }); bus.publish({ type: 'sources' }); return youtubeSource(db); };
  const ask = async <T>(fn: () => Promise<T>): Promise<T> => { try { return await fn(); } catch (e) { if (e instanceof YouTubeError) throw new HttpError(422, `${e.message} Nothing was changed.`); throw e; } };
  const service = async () => {
    const { secret } = await readYouTube(db);
    if (!secret) throw new HttpError(409, 'Add a YouTube key first.');
    return new YouTubeApi(openKey(secret, config), config.YOUTUBE_API_URL);
  };

  app.get('/api/sources/youtube', viewer, () => youtubeSource(db));
  app.put('/api/sources/youtube/key', owner, async (req) => {
    const { key } = z.object({ key: z.string().trim().regex(/^[\w-]{30,80}$/, 'That does not look like a Google API key.') }).strict().parse(req.body);
    await ask(() => new YouTubeApi(key, config.YOUTUBE_API_URL).check());
    await saveKey(db, config, key);
    await audit(db, bus, { category: 'SOURCE', event: 'YOUTUBE_CONFIGURED', message: 'YouTube key saved', actorId: req.user!.id });
    return changed();
  });
  app.post('/api/sources/youtube/search', owner, async (req) => {
    const { name } = z.object({ name: z.string().trim().min(2, 'Enter the name of the channel').max(200) }).strict().parse(req.body);
    const api = await service();
    return { channels: await ask(() => api.findChannels(name)) };
  });
  app.post('/api/sources/youtube/channels', owner, async (req) => {
    const { id, leads } = z.object({ id: z.string().regex(/^UC[\w-]{22}$/), leads: z.boolean() }).strict().parse(req.body);
    const api = await service(), found = await ask(() => api.channel(id)), { channels } = await readYouTube(db);
    if (!found) throw new HttpError(404, 'YouTube does not know this channel.');
    if (channels.some((c) => c.id === id)) throw new HttpError(409, `${found.title} is already in the list.`);
    if (channels.length >= MAX_CHANNELS) throw new HttpError(409, `At most ${MAX_CHANNELS} channels can be watched with the free key.`);
    await saveChannels(db, [...channels, { ...found, leads, market: 'XAUUSD', auto: false }]);
    await audit(db, bus, { category: 'SOURCE', event: 'YOUTUBE_CHANNEL', message: `Watching when ${found.title} is live`, actorId: req.user!.id });
    return changed();
  });
  app.put('/api/sources/youtube/channels/:id', owner, async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const change = z.object({ market: z.string().regex(/^[A-Z0-9]{3,12}$/).nullable(), auto: z.boolean(), leads: z.boolean() }).partial().strict().parse(req.body);
    const { channels } = await readYouTube(db), before = channels.find((c) => c.id === id);
    if (!before) throw new HttpError(404, 'This channel is not in the list.');
    const after: SavedChannel = { ...before, ...change };
    await saveChannels(db, channels.map((c) => (c.id === id ? after : c)));
    if (after.auto !== before.auto) await audit(db, bus, { category: 'SOURCE', event: 'STREAM_AUTO', message: after.auto ? `Trades from ${before.title} start without asking when the words and the box agree` : `Every trade from ${before.title} asks first`, actorId: req.user!.id });
    if (after.leads !== before.leads) await audit(db, bus, { category: 'SOURCE', event: 'STREAM_LEADS', message: after.leads ? `Telegram trades pause while ${before.title} is live` : `Telegram trades continue while ${before.title} is live`, actorId: req.user!.id });
    return changed();
  });
  app.delete('/api/sources/youtube/channels/:id', owner, async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params), { channels } = await readYouTube(db), old = channels.find((c) => c.id === id);
    if (!old) throw new HttpError(404, 'This channel is not in the list.');
    await saveChannels(db, channels.filter((c) => c.id !== id));
    await audit(db, bus, { category: 'SOURCE', event: 'YOUTUBE_CHANNEL', message: `${old.title} is no longer watched`, actorId: req.user!.id });
    return changed();
  });
  app.post('/api/sources/youtube/disconnect', owner, async (req) => {
    await removeYouTube(db);
    await audit(db, bus, { category: 'SOURCE', event: 'YOUTUBE_REMOVED', message: 'YouTube channels removed and the key deleted', actorId: req.user!.id });
    return changed();
  });

  /** The settings are read each time, so a change counts for the next word. */
  const watch = async (id: string | null): Promise<StreamWatch> => {
    const { rows } = await db.query('SELECT monitoring_enabled AS on FROM settings');
    if (!rows[0]?.on) throw new HttpError(409, 'Monitoring is off. Switch it on at the bottom of the page.');
    const stream = id === null ? OTHER : (await readYouTube(db)).channels.find((c) => c.id === id);
    if (!stream) throw new HttpError(404, 'This channel is not in the list.');
    let w = watches.get(stream.id);
    if (!w) watches.set(stream.id, w = new StreamWatch(engine, wake, stream));
    w.stream = stream;
    return w;
  };
  app.post('/api/stream/chart', { ...trader, bodyLimit: 6 * 1024 * 1024 }, async (req): Promise<StreamAnswer> => {
    const b = z.object({ channelId, picture: z.base64().max(5_500_000), text: lines, price: price.nullable(), plans: z.array(plan).min(1).max(6) }).strict().parse(req.body), picture = Buffer.from(b.picture, 'base64');
    if (!(await pictureType(picture))) throw new HttpError(422, 'This is not a picture.');
    return (await watch(b.channelId)).look(named({ text: b.text, price: b.price, plans: b.plans, problem: null }), picture);
  });
  app.post('/api/stream/text', trader, async (req): Promise<StreamAnswer> => {
    const b = z.object({ channelId, text: lines }).strict().parse(req.body);
    return (await watch(b.channelId)).read(b.text);
  });
  app.post('/api/stream/speech', trader, async (req) => {
    const b = z.object({ channelId, text: z.string().trim().min(1).max(2000), drawn: z.enum(['NO', 'READ', 'NEW']).default('NO') }).strict().parse(req.body);
    return (await watch(b.channelId)).hear(b.text, b.drawn);
  });
}
