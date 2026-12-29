import type { SourceCheck, TelegramSource } from '@agent/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import type { Bus } from '../bus.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { HttpError } from '../errors.js';
import { TelegramApi, TelegramError } from '../telegram/api.js';
import { getChat, listChats, openToken, readConnection, removeConnection, saveConnection, setPaused, telegramSource } from '../telegram/store.js';

const connect = z.object({ token: z.string().trim().regex(/^\d{5,20}:[A-Za-z0-9_-]{30,100}$/, 'That does not look like a bot token. Copy the whole line from @BotFather.') }).strict();
const chatParams = z.object({ id: z.string().regex(/^-?\d{1,20}$/) });

export function sourceRoutes(app: FastifyInstance, { config, db, bus }: { config: Config; db: Db; bus: Bus }) {
  const viewer = { preHandler: requireRole('VIEWER') };
  const trader = { preHandler: requireRole('TRADER') };
  const owner = { preHandler: requireRole('OWNER') };

  /** Tells the reader in the worker, and every open dashboard. */
  const changed = async (): Promise<TelegramSource> => {
    bus.publish({ type: 'telegram' });
    bus.publish({ type: 'sources' });
    return telegramSource(db);
  };

  app.get('/api/sources/telegram', viewer, () => telegramSource(db));

  app.put('/api/sources/telegram', owner, async (req) => {
    const { token } = connect.parse(req.body);
    const api = new TelegramApi(token, config.TELEGRAM_API_URL);
    try {
      const bot = await api.getMe();
      // Taking over would silently break whatever is using the bot now.
      if ((await api.getWebhookInfo()).url) throw new HttpError(422, 'Another service already uses this bot. Create a separate bot for the agent.');
      await saveConnection(db, config, token, bot);
      await audit(db, bus, { category: 'SOURCE', event: 'TELEGRAM_CONFIGURED', message: `Telegram bot @${bot.username} connected`, actorId: req.user!.id });
    } catch (e) {
      if (e instanceof TelegramError) throw new HttpError(422, `${e.message} Nothing was changed.`);
      throw e;
    }
    return changed();
  });

  app.post('/api/sources/telegram/disconnect', owner, async (req) => {
    await removeConnection(db);
    await audit(db, bus, { category: 'SOURCE', event: 'TELEGRAM_REMOVED', message: 'Telegram bot removed and its token deleted', actorId: req.user!.id });
    return changed();
  });

  app.put('/api/sources/telegram/paused', trader, async (req) => {
    const { paused } = z.object({ paused: z.boolean() }).strict().parse(req.body);
    if (!(await readConnection(db)).secret) throw new HttpError(409, 'Connect a bot first.');
    await setPaused(db, paused);
    await audit(db, bus, { category: 'SOURCE', event: 'TELEGRAM_PAUSE_CHANGED', message: paused ? 'Telegram pause requested' : 'Telegram resume requested', actorId: req.user!.id });
    return changed();
  });

  /** Asks Telegram now, instead of repeating what is stored. */
  app.post('/api/sources/telegram/test', trader, async (): Promise<{ checks: SourceCheck[] }> => {
    const c = await readConnection(db);
    if (!c.secret) throw new HttpError(409, 'Connect a bot first.');
    const api = new TelegramApi(openToken(c, config), config.TELEGRAM_API_URL);
    const checks: SourceCheck[] = [];
    let botId: number;
    try {
      const bot = await api.getMe();
      botId = bot.id;
      checks.push({ ok: true, text: `Telegram accepts the token of @${bot.username}` });
    } catch (e) {
      if (!(e instanceof TelegramError)) throw e;
      return { checks: [{ ok: false, text: e.message }] };
    }
    const allowed = (await listChats(db)).filter((x) => x.status === 'ALLOWED');
    for (const chat of allowed) {
      if (chat.type === 'PRIVATE') { checks.push({ ok: chat.canRead, text: chat.canRead ? `${chat.title} can forward messages to the bot` : `${chat.title} has blocked the bot` }); continue; }
      const member = await api.getChatMember(chat.id, botId).catch((e) => { if (e instanceof TelegramError) return null; throw e; });
      const ok = member?.status === 'administrator';
      checks.push({ ok, text: ok ? `The bot is an administrator of ${chat.title}` : `The bot is not an administrator of ${chat.title}, so it cannot read it` });
    }
    if (!allowed.length) checks.push({ ok: false, text: 'No channel or chat is allowed yet' });
    return { checks };
  });

  app.put('/api/sources/telegram/chats/:id', owner, async (req) => {
    const { id } = chatParams.parse(req.params);
    const { allowed } = z.object({ allowed: z.boolean() }).strict().parse(req.body);
    const chat = await getChat(db, id);
    if (!chat) throw new HttpError(404, 'This chat does not exist.');
    if (allowed && chat.type === 'GROUP') throw new HttpError(422, 'Groups are not read, because any member could post a signal.');
    await db.query('UPDATE telegram_chats SET status = $2 WHERE chat_id = $1', [id, allowed ? 'ALLOWED' : 'BLOCKED']);
    await audit(db, bus, { category: 'SOURCE', event: allowed ? 'TELEGRAM_CHAT_ALLOWED' : 'TELEGRAM_CHAT_BLOCKED', message: `${chat.title} ${allowed ? 'may be read' : 'is no longer read'}`, actorId: req.user!.id });
    return changed();
  });
}
