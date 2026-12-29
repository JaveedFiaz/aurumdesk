import { audit } from '../audit.js';
import type { Bus } from '../bus.js';
import { MAX_PICTURE_BYTES } from '../chart/read.js';
import type { Config } from '../config.js';
import { isConnectionError, type Db } from '../db/index.js';
import { getSettings } from '../settings.js';
import type { Media, SignalEngine } from '../signals/engine.js';
import { openAccount, readable, type Account, type OpenAccount, type Post } from './account.js';
import { openSignIn, readAccount, setAccountStatus, setLast, type AccountRow, type ChosenChat } from './account-store.js';
import { TelegramError } from './api.js';

/** Signals are urgent, but Telegram slows down programs that ask too often. */
const READ_MS = 3_000;
const IDLE_MS = 5_000;
const REPORT_MS = 30_000;
const ADMINS_MS = 10 * 60_000;
/** After an outage, at most this many pages of 50 messages are read back. */
const MAX_PAGES = 10;

/** Reads the one chat the owner chose, with the owner's own account. It asks for that chat only and cannot send anything. */
export class AccountReader {
  private stopped = false;
  private failures = 0;
  private wakeUp = new AbortController();
  private running: Promise<void> | null = null;
  private unsubscribe: () => void = () => {};
  private open: { account: Promise<Account>; secret: string } | null = null;
  private seen = new Map<string, number>();
  private admins: { chatId: string; ids: Set<number>; at: number } | null = null;

  constructor(private readonly d: { db: Db; bus: Bus; config: Config; engine: SignalEngine; onStored: () => void; openAccount?: OpenAccount }) {}

  start(): void {
    this.unsubscribe = this.d.bus.subscribe((e) => { if (e.type === 'settings' || e.type === 'telegram') this.wakeUp.abort(); });
    this.running = (async () => {
      while (!this.stopped) {
        this.wakeUp = new AbortController();
        const { signal } = this.wakeUp;
        const wait = await this.cycle().catch((e: Error) => { console.error('[telegram account]', e.message); return IDLE_MS; });
        if (!signal.aborted) await new Promise<void>((done) => { const t = setTimeout(done, wait); signal.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true }); });
      }
      await this.close();
    })();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribe();
    this.wakeUp.abort();
    await this.running;
    await this.close();
  }

  /** One round. Returns how long to wait before the next. */
  async cycle(): Promise<number> {
    const { db } = this.d;
    const row = await readAccount(db);
    if (!row.secret || !row.chat) { await this.close(); return IDLE_MS; }
    const { secret, chat } = row;
    if (row.paused || !(await getSettings(db)).controls.monitoringEnabled) {
      await this.close();
      await this.status(row, 'PAUSED', row.paused ? 'Paused by you' : 'Monitoring is switched off');
      return IDLE_MS;
    }

    let posts: Post[];
    let allowed: (p: Post) => boolean;
    try {
      const account = await this.account(row);
      posts = await this.newest(account, chat);
      allowed = await this.senders(account, chat);
    } catch (e) {
      if (isConnectionError(e)) throw e;
      const known = readable(e);
      this.failures++;
      // A fresh connection each time, in case the old one is stuck.
      await this.close();
      const final = !known.temporary;
      if (final || known.kind === 'LIMIT' || this.failures >= 3) await this.status(row, 'DISCONNECTED', known.message);
      return known.retryAfterMs ?? (final ? 60_000 : Math.min(1000 * 2 ** this.failures, 30_000));
    }
    this.failures = 0;

    let stored = false;
    let last = chat.last;
    for (const p of posts) {
      const key = `${chat.id}:${p.id}`;
      if (this.seen.get(key) === p.edited) continue;
      if (p.content && allowed(p)) {
        stored = (await this.d.engine.ingest({
          source: 'TELEGRAM', channelId: chat.id, channel: chat.title, externalId: String(p.id), occurredAt: p.at, ...p.content,
          ...(p.replyTo && { replyTo: String(p.replyTo) }),
        })).isNew || stored;
      }
      this.seen.set(key, p.edited);
      last = Math.max(last, p.id);
    }
    // Only recent messages are asked for again, so older marks are not needed.
    for (const key of this.seen.keys()) { if (this.seen.size <= 2_000) break; this.seen.delete(key); }
    if (last > chat.last) await setLast(db, secret, chat.id, last);
    if (stored) this.d.onStored();
    if (last > chat.last) this.d.bus.publish({ type: 'sources' });
    await this.status(row, 'CONNECTED', `Reading ${chat.title}`);
    return READ_MS;
  }

  /** For the chart reader, which needs a picture some time after its message was stored. */
  async picture(channelId: string, media: Media): Promise<Buffer> {
    const row = await readAccount(this.d.db);
    if (!row.secret || row.chat?.id !== channelId || !media.messageId) throw new TelegramError('OTHER', 'The picture is no longer available.');
    return (await this.account(row)).picture(row.chat.peer, media.messageId, MAX_PICTURE_BYTES);
  }

  /** Recent messages, oldest first. Goes further back only when some were missed. */
  private async newest(account: Account, chat: ChosenChat): Promise<Post[]> {
    const all = await account.posts(chat.peer);
    let page = all;
    for (let i = 1; i < MAX_PAGES && page.length && page.at(-1)!.id > Math.max(chat.last, chat.after) + 1; i++) {
      const oldest = page.at(-1)!;
      page = await account.posts(chat.peer, { id: oldest.id, date: 0 });
      all.push(...page);
    }
    return all.filter((p) => p.id > chat.after).sort((a, b) => a.id - b.id);
  }

  /** In a group any member can write, so only its administrators count. */
  private async senders(account: Account, chat: ChosenChat): Promise<(p: Post) => boolean> {
    if (chat.type !== 'GROUP') return () => true;
    if (this.admins?.chatId !== chat.id || Date.now() - this.admins.at > ADMINS_MS) this.admins = { chatId: chat.id, ids: new Set(await account.admins(chat.peer)), at: Date.now() };
    const { ids } = this.admins;
    // Administrators can also write in the name of the group itself.
    return (p) => ids.has(p.senderId) || String(p.senderId) === chat.id;
  }

  private async account(row: AccountRow): Promise<Account> {
    if (this.open?.secret === row.secret) return this.open.account;
    await this.close();
    const { session, ...keys } = openSignInOrExplain(row, this.d.config);
    // Set before waiting, so that a picture asked for meanwhile uses the same connection.
    this.open = { account: (this.d.openAccount ?? openAccount)(keys, session), secret: row.secret! };
    return this.open.account;
  }

  private async close(): Promise<void> {
    const { open } = this;
    this.open = null;
    await (await open?.account.catch(() => null))?.close();
  }

  private async status(row: AccountRow, next: 'CONNECTED' | 'DISCONNECTED' | 'PAUSED', detail: string): Promise<void> {
    const same = row.status === next && row.detail === detail;
    if (same && Date.now() - row.updatedAt.getTime() < REPORT_MS) return;
    await setAccountStatus(this.d.db, row.secret!, next, detail);
    if (same) return;
    this.d.bus.publish({ type: 'sources' });
    if (row.status === next) return;
    const [level, event, message] = next === 'DISCONNECTED' ? ['ERROR', 'SOURCE_DISCONNECTED', `Telegram account disconnected. ${detail}`] as const
      : next === 'PAUSED' ? ['INFO', 'SOURCE_PAUSED', 'Telegram account paused'] as const : ['INFO', 'SOURCE_CONNECTED', `Telegram account connected. ${detail}`] as const;
    await audit(this.d.db, this.d.bus, { level, category: 'SOURCE', event, message });
  }
}

function openSignInOrExplain(row: AccountRow, config: Config) {
  try { return openSignIn(row, config); } catch { throw new TelegramError('AUTH', 'The saved sign-in cannot be opened. Sign in again.'); }
}
