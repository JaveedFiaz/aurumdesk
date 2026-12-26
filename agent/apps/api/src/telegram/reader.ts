import type { TelegramChat } from '@agent/shared';
import { audit } from '../audit.js';
import type { Bus } from '../bus.js';
import type { Config } from '../config.js';
import { isConnectionError, type Db } from '../db/index.js';
import { getSettings } from '../settings.js';
import type { SignalEngine } from '../signals/engine.js';
import { TelegramApi, TelegramError } from './api.js';
import { contentOf, titleOf, updateSchema, type Chat, type TelegramMessage } from './message.js';
import { getChat, openToken, readConnection, setOffset, setStatus } from './store.js';

const LONG_POLL_SECONDS = 25;
/** How often settings are looked at while there is nothing to read. */
const IDLE_MS = 5_000;
const MAX_NEW_CHATS = 50;

/**
 * Reads the bot's messages by long polling, so the PC needs no public address.
 * A message is confirmed to Telegram only after it is stored: a crash can cause a
 * repeat, which the engine ignores, but never a loss.
 */
export class TelegramReader {
  private stopped = false;
  private failures = 0;
  private wakeUp = new AbortController();
  private running: Promise<void> | null = null;
  private unsubscribe: () => void = () => {};

  constructor(private readonly d: { db: Db; bus: Bus; config: Config; engine: SignalEngine; onStored: () => void }) {}

  start(): void {
    // Applies changes from the dashboard at once instead of after the current wait.
    this.unsubscribe = this.d.bus.subscribe((e) => { if (e.type === 'settings' || e.type === 'telegram') this.wakeUp.abort(); });
    this.running = (async () => {
      while (!this.stopped) {
        this.wakeUp = new AbortController();
        const { signal } = this.wakeUp;
        const wait = await this.cycle(signal).catch((e: Error) => { console.error('[telegram]', e.message); return IDLE_MS; });
        if (wait && !signal.aborted) await new Promise<void>((done) => { const t = setTimeout(done, wait); signal.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true }); });
      }
    })();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribe();
    this.wakeUp.abort();
    await this.running;
  }

  /** One round. Returns how long to wait before the next. */
  async cycle(signal: AbortSignal, seconds = LONG_POLL_SECONDS): Promise<number> {
    const { db, config } = this.d;
    const c = await readConnection(db);
    if (!c.secret || !c.bot) return IDLE_MS;
    const { id: botId, username } = c.bot;
    const status = async (next: 'CONNECTED' | 'DISCONNECTED' | 'PAUSED', detail: string) => {
      await setStatus(db, botId, next, detail);
      if (c.status === next && c.detail === detail) return;
      this.d.bus.publish({ type: 'sources' });
      if (c.status === next) return;
      if (next === 'DISCONNECTED') await this.log('ERROR', 'SOURCE_DISCONNECTED', `Telegram disconnected. ${detail}`);
      else await this.log('INFO', next === 'PAUSED' ? 'SOURCE_PAUSED' : 'SOURCE_CONNECTED', next === 'PAUSED' ? 'Telegram paused' : 'Telegram connected');
    };

    const monitoring = (await getSettings(db)).controls.monitoringEnabled;
    if (c.paused || !monitoring) {
      await status('PAUSED', c.paused ? 'Paused by you' : 'Monitoring is switched off');
      return IDLE_MS;
    }

    let updates: unknown[];
    try {
      const api = new TelegramApi(openToken(c, config), config.TELEGRAM_API_URL);
      // After a problem, a short request shows quickly whether it is over.
      updates = await api.getUpdates(c.offset, this.failures ? 0 : seconds, signal);
    } catch (e) {
      if (signal.aborted) return 0;
      this.failures++;
      const known = e instanceof TelegramError ? e : null;
      const final = known?.kind === 'AUTH' || !known;
      // One failed request is normal. The same goes for a conflict just after a restart, which is our own previous request ending.
      if (final || this.failures >= 3) await status('DISCONNECTED', known?.message ?? 'The saved token cannot be opened. Connect the bot again.');
      return known?.retryAfterMs ?? (final ? 60_000 : Math.min(1000 * 2 ** (this.failures - 1), 30_000));
    }
    this.failures = 0;

    let stored = false;
    for (const u of updates) stored = (await this.handle(u)) || stored;
    if (stored) {
      this.d.onStored();
      this.d.bus.publish({ type: 'sources' });
    }
    const last = updates.at(-1) as { update_id: number } | undefined;
    // The offset is only needed until the next request. Keeping it longer could skip messages, because Telegram restarts its numbering after a quiet week.
    if (last) await setOffset(db, botId, last.update_id + 1);
    else if (c.offset !== null) await setOffset(db, botId, null);
    await status('CONNECTED', `Reading as @${username}`);
    return 0;
  }

  /** Stores one update. Throws only when the database is away, so that the same update is tried again. */
  private async handle(raw: unknown): Promise<boolean> {
    try {
      const u = updateSchema.parse(raw);
      if (u.my_chat_member) await this.membership(u.my_chat_member.chat, u.my_chat_member.new_chat_member.status);
      const m = u.channel_post ?? u.edited_channel_post ?? u.message ?? u.edited_message;
      return m ? await this.message(m) : false;
    } catch (e) {
      if (isConnectionError(e)) throw e;
      console.error('[telegram] update skipped:', (e as Error).message);
      await this.log('ERROR', 'TELEGRAM_UPDATE_FAILED', 'A Telegram message could not be read and was skipped', { reason: (e as Error).message.slice(0, 500), updateId: (raw as { update_id?: number }).update_id });
      return false;
    }
  }

  private async message(m: TelegramMessage): Promise<boolean> {
    const known = await this.remember(m.chat);
    if (known?.status !== 'ALLOWED') return false;
    const at = new Date(m.date * 1000);
    await this.d.db.query('UPDATE telegram_chats SET last_message_at = greatest(last_message_at, $2), can_read = true WHERE chat_id = $1', [known.id, at]);
    const content = contentOf(m);
    if (!content) return false;
    const base = { source: 'TELEGRAM' as const, ...content };

    if (known.type === 'CHANNEL') {
      return this.store({ ...base, channelId: known.id, channel: known.title, externalId: String(m.message_id), occurredAt: at, ...(m.reply_to_message && { replyTo: String(m.reply_to_message.message_id) }) });
    }

    // The private inbox. A forwarded channel post counts as that post, so it can never appear twice.
    if (content.text.startsWith('/')) return false;
    const origin = m.forward_origin;
    if (origin?.type === 'channel' && origin.chat && origin.message_id !== undefined) {
      const direct = await getChat(this.d.db, String(origin.chat.id));
      if (direct?.status === 'ALLOWED' && direct.canRead) {
        await this.log('INFO', 'FORWARD_IGNORED', `Forwarded message ignored: ${direct.title} is already read directly`);
        return false;
      }
      return this.store({ ...base, channelId: String(origin.chat.id), channel: `${titleOf(origin.chat)}, forwarded`, externalId: String(origin.message_id), occurredAt: new Date(origin.date * 1000) });
    }
    return this.store({
      ...base, channelId: `inbox:${known.id}`, channel: 'Private inbox', externalId: String(m.message_id), occurredAt: new Date((origin?.date ?? m.date) * 1000),
      ...(m.reply_to_message && { replyTo: String(m.reply_to_message.message_id) }),
    });
  }

  private async store(m: Parameters<SignalEngine['ingest']>[0]): Promise<boolean> {
    return (await this.d.engine.ingest(m)).isNew;
  }

  /** Lists a chat the first time it is seen. The owner decides whether it may be read. */
  private async remember(chat: Chat): Promise<TelegramChat | undefined> {
    const { db, bus } = this.d;
    const id = String(chat.id);
    const title = titleOf(chat).toWellFormed().replaceAll('\0', '');
    const known = await getChat(db, id);
    if (known) {
      if (known.title !== title) await db.query('UPDATE telegram_chats SET title = $2 WHERE chat_id = $1', [id, title]);
      return { ...known, title };
    }
    // Anyone can find a bot and write to it, so the list of strangers is limited.
    const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM telegram_chats WHERE status = 'NEW'");
    if (rows[0]!.n >= MAX_NEW_CHATS) return undefined;
    const type = chat.type === 'channel' ? 'CHANNEL' : chat.type === 'private' ? 'PRIVATE' : 'GROUP';
    await db.query('INSERT INTO telegram_chats (chat_id, type, title) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, type, title]);
    await this.log('WARN', 'TELEGRAM_CHAT_FOUND', type === 'GROUP' ? `The bot was added to the group ${title}. Groups are not read.` : `New Telegram ${type === 'CHANNEL' ? 'channel' : 'chat'}: ${title}. Allow it in Signal sources to read it.`);
    bus.publish({ type: 'sources' });
    return getChat(db, id);
  }

  /** The bot was added to a channel, or lost its access. */
  private async membership(chat: Chat, status: string): Promise<void> {
    const canRead = chat.type === 'channel' ? ['administrator', 'creator'].includes(status) : !['left', 'kicked'].includes(status);
    if (!canRead && !(await getChat(this.d.db, String(chat.id)))) return;
    const known = await this.remember(chat);
    if (!known || known.canRead === canRead) return;
    await this.d.db.query('UPDATE telegram_chats SET can_read = $2 WHERE chat_id = $1', [known.id, canRead]);
    if (known.status === 'ALLOWED') {
      if (canRead) await this.log('INFO', 'CHANNEL_ACCESS_RESTORED', `The bot can read ${known.title} again`);
      else await this.log('ERROR', 'CHANNEL_ACCESS_LOST', `The bot can no longer read ${known.title}`);
    }
    this.d.bus.publish({ type: 'sources' });
  }

  private log(level: 'INFO' | 'WARN' | 'ERROR', event: string, message: string, data?: Record<string, unknown>) {
    return audit(this.d.db, this.d.bus, { level, category: 'SOURCE', event, message, ...(data && { data }) });
  }
}
