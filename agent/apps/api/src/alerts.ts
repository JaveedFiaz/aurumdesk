import type { LogEntry } from '@agent/shared';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { z } from 'zod';
import type { Bus } from './bus.js';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { HttpError } from './errors.js';
import { decryptSecret, encryptSecret } from './secrets.js';

/** The push services of the browsers. The agent calls no other address a browser may name. */
const SERVICES = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
export const deviceSchema = z.object({
  endpoint: z.url().max(1000).refine((v) => { const u = URL.parse(v); return u?.protocol === 'https:' && !u.port && SERVICES.some((s) => s.test(u.hostname)); }, 'This browser uses a push service the agent does not know.'),
  keys: z.object({ p256dh: z.string().min(80).max(100).regex(/^[\w-]+=*$/), auth: z.string().min(20).max(30).regex(/^[\w-]+=*$/) }).strict(),
  label: z.string().trim().min(1).max(60),
}).strict();

const TITLES: Record<string, string> = {
  PAPER_OPENED: 'Trade opened', PAPER_PARTLY_CLOSED: 'Part closed', PAPER_CLOSED: 'Trade closed', PAPER_ORDER_PLACED: 'Order waiting',
  DEMO_OPENED: 'Exness demo: trade opened', DEMO_PARTLY_CLOSED: 'Exness demo: part closed', DEMO_CLOSED: 'Exness demo: trade closed',
  DEMO_NOT_TRADED: 'Exness demo: not traded', DEMO_REJECTED: 'Exness demo: order refused', DEMO_UNCERTAIN: 'Exness demo: order unclear', DEMO_CHANGE_FAILED: 'Exness demo needs a look', DEMO_ACCOUNT_CHANGED: 'Another demo account',
  SIGNAL_NEEDS_APPROVAL: 'Your approval is needed', PAPER_ASKS: 'Your approval is needed',
  YOUTUBE_LIVE: 'Live stream started',
  DAILY_LOCK: 'Daily loss limit reached', LOSS_STOP: 'No more trades today', EXNESS_PROBLEM: 'Exness prices stopped', EXNESS_SILENT: 'Exness prices stopped', COMPONENT_DOWN: 'Part of the agent is down',
};
/** What the phone shows for a log entry, or null when it is not worth an alert. */
export function alertFor(e: Pick<LogEntry, 'event' | 'message' | 'data'>): { title: string; body: string; tag: string; url: string } | null {
  const title = TITLES[e.event];
  if (!title) return null;
  const approval = /APPROVAL|ASKS/.test(e.event), trade = /^(PAPER|DEMO)_/.test(e.event);
  // The same tag replaces the earlier alert on the phone, so one trade does not fill the screen.
  return { title, body: e.message.replace(/^(Paper|Demo): /, (x) => (e.event.startsWith('PAPER') ? x : '')).slice(0, 300), tag: `${e.event.split('_')[0]}:${String(e.data.signalId ?? e.event)}`, url: e.event === 'YOUTUBE_LIVE' ? '/live/' : approval ? '/approvals/' : trade ? '/positions/' : '/logs/' };
}

export type Send = (device: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string, keys: { publicKey: string; privateKey: string }) => Promise<void>;

export class Alerts {
  private keys: Promise<{ publicKey: string; privateKey: string }> | null = null;
  private readonly seen = new Set<string>();
  private readonly send: Send;

  constructor(private readonly db: Db, private readonly bus: Bus, private readonly config: Config, send?: Send) {
    const subject = [config.PUBLIC_URL, config.PHONE_URL].find(Boolean) ?? 'mailto:alerts@example.com';
    this.send = send ?? (async (d, payload, k) => { await sendNotification(d, payload, { vapidDetails: { subject, ...k }, TTL: 3600, urgency: 'high', timeout: 10_000 }); });
  }

  start(): () => void {
    return this.bus.subscribe((e) => {
      if (e.type !== 'log' || this.seen.has(e.payload.id)) return;
      const alert = alertFor(e.payload);
      if (!alert) return;
      this.seen.add(e.payload.id);
      if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value!);
      this.toAll(alert).catch((err: Error) => console.error('[alerts]', err.message));
    });
  }

  /** Made once. The private half is stored encrypted. */
  private load(): Promise<{ publicKey: string; privateKey: string }> {
    return (this.keys ??= (async () => {
      const made = generateVAPIDKeys();
      await this.db.query('INSERT INTO push_keys (public_key, private_key) VALUES ($1,$2) ON CONFLICT DO NOTHING', [made.publicKey, encryptSecret(made.privateKey, this.config.ENCRYPTION_KEY, 'push')]);
      const { rows: [r] } = await this.db.query<{ public_key: string; private_key: string }>('SELECT * FROM push_keys');
      return { publicKey: r!.public_key, privateKey: decryptSecret(r!.private_key, this.config.ENCRYPTION_KEY, 'push') };
    })().catch((e) => { this.keys = null; throw e; }));
  }
  async publicKey(): Promise<string> { return (await this.load()).publicKey; }

  async list(userId: string) {
    return (await this.db.query<{ id: string; label: string; createdAt: Date; endpoint: string }>('SELECT id, label, created_at AS "createdAt", endpoint FROM push_devices WHERE user_id=$1 ORDER BY created_at', [userId])).rows;
  }
  async add(userId: string, d: z.infer<typeof deviceSchema>): Promise<void> {
    if ((await this.list(userId)).filter((x) => x.endpoint !== d.endpoint).length >= 10) throw new HttpError(409, 'Ten devices already get alerts. Remove one first.');
    await this.db.query('INSERT INTO push_devices (user_id, endpoint, keys, label) VALUES ($1,$2,$3,$4) ON CONFLICT (endpoint) DO UPDATE SET user_id=$1, keys=$3, label=$4', [userId, d.endpoint, d.keys, d.label]);
  }
  async remove(userId: string, id: string): Promise<void> { await this.db.query('DELETE FROM push_devices WHERE id=$1 AND user_id=$2', [id, userId]); }

  /** Returns how many devices the push services accepted it for. */
  async toAll(alert: object, userId?: string): Promise<number> {
    const { rows } = await this.db.query<{ id: string; endpoint: string; keys: { p256dh: string; auth: string } }>('SELECT d.id, d.endpoint, d.keys FROM push_devices d JOIN users u ON u.id = d.user_id WHERE u.disabled_at IS NULL AND ($1::uuid IS NULL OR u.id = $1)', [userId ?? null]);
    if (!rows.length) return 0;
    const keys = await this.load();
    const sent = await Promise.all(rows.map(async (d) => {
      try {
        await this.send({ endpoint: d.endpoint, keys: d.keys }, JSON.stringify(alert), keys);
        await this.db.query('UPDATE push_devices SET last_ok_at=now() WHERE id=$1', [d.id]);
        return true;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        // The browser withdrew its permission or was removed.
        if (code === 404 || code === 410) await this.db.query('DELETE FROM push_devices WHERE id=$1', [d.id]);
        else console.error('[alerts] not delivered:', code ?? (e as Error).message);
        return false;
      }
    }));
    return sent.filter(Boolean).length;
  }
}
