import type { StreamChannel, YouTubeSource } from '@agent/shared';
import type { Config } from '../config.js';
import type { Queryable } from '../db/index.js';
import { decryptSecret, encryptSecret } from '../secrets.js';

export type SavedChannel = Omit<StreamChannel, 'live'> & { uploads: string };
type Live = Record<string, NonNullable<StreamChannel['live']>>;
export interface Connection { status: YouTubeSource['status']; detail: string; secret: string | null; channels: SavedChannel[]; live: Live }

export async function readYouTube(q: Queryable): Promise<Connection> {
  const { rows } = await q.query(`SELECT status, status_detail, config, credentials_encrypted FROM integrations WHERE id = 'YOUTUBE'`), r = rows[0]!;
  return { status: r.status, detail: r.status_detail, secret: r.credentials_encrypted, channels: r.config.channels ?? [], live: r.config.live ?? {} };
}
export const openKey = (secret: string, config: Pick<Config, 'ENCRYPTION_KEY'>) => decryptSecret(secret, config.ENCRYPTION_KEY, 'YOUTUBE');

export const saveKey = (q: Queryable, config: Pick<Config, 'ENCRYPTION_KEY'>, key: string) =>
  q.query(`UPDATE integrations SET credentials_encrypted = $1, status = CASE WHEN jsonb_array_length(coalesce(config->'channels', '[]')) > 0 THEN 'CONNECTED' ELSE 'NOT_CONFIGURED' END, status_detail = 'Choose the channels', updated_at = now() WHERE id = 'YOUTUBE'`, [encryptSecret(key, config.ENCRYPTION_KEY, 'YOUTUBE')]);
export const saveChannels = (q: Queryable, channels: SavedChannel[]) =>
  q.query(`UPDATE integrations SET config = config || jsonb_build_object('channels', $1::jsonb), status = CASE WHEN jsonb_array_length($1::jsonb) > 0 THEN CASE status WHEN 'NOT_CONFIGURED' THEN 'CONNECTED' ELSE status END ELSE 'NOT_CONFIGURED' END,
    status_detail = CASE WHEN jsonb_array_length($1::jsonb) > 0 THEN status_detail ELSE 'Choose the channels' END, updated_at = now() WHERE id = 'YOUTUBE'`, [JSON.stringify(channels)]);
export const removeYouTube = (q: Queryable) => q.query(`UPDATE integrations SET status = 'NOT_CONFIGURED', status_detail = '', config = '{}', credentials_encrypted = NULL, updated_at = now() WHERE id = 'YOUTUBE'`);
/** Only an answer from YouTube counts as checked. After a failure the last known state stays, with its old time. */
export const saveLive = (q: Queryable, status: 'CONNECTED' | 'DISCONNECTED', detail: string, live: Live | null) =>
  q.query(`UPDATE integrations SET status = $1, status_detail = $2, config = CASE WHEN $3::jsonb IS NULL THEN config ELSE config || jsonb_build_object('live', $3::jsonb, 'checkedAt', now()) END, updated_at = now()
    WHERE id = 'YOUTUBE' AND credentials_encrypted IS NOT NULL AND jsonb_array_length(coalesce(config->'channels', '[]')) > 0`, [status, detail, live && JSON.stringify(live)]);

/**
 * The channel whose stream decides instead of Telegram right now, or null. An old answer does not count: when YouTube
 * cannot be asked for a while, Telegram must not stay switched off.
 */
export async function leadingStream(q: Queryable): Promise<string | null> {
  const { rows } = await q.query<{ title: string }>(`SELECT c->>'title' AS title FROM integrations, jsonb_array_elements(coalesce(config->'channels', '[]')) c
    WHERE id = 'YOUTUBE' AND (c->>'leads')::boolean AND config->'live' ? (c->>'id') AND (config->>'checkedAt')::timestamptz > now() - interval '15 minutes' LIMIT 1`);
  return rows[0]?.title ?? null;
}

export const leads = async (q: Queryable, channelId: string): Promise<boolean> =>
  (await readYouTube(q)).channels.some((c) => c.id === channelId && c.leads);

/** What the dashboard may know. The key is never part of it. */
export async function youtubeSource(q: Queryable): Promise<YouTubeSource> {
  const { status, detail, secret, channels, live } = await readYouTube(q);
  return { status, detail, hasKey: secret !== null, channels: channels.map(({ uploads: _, ...c }) => ({ ...c, live: live[c.id] ?? null })) };
}
