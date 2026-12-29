import type { TelegramChat, TelegramSource } from '@agent/shared';
import type { Config } from '../config.js';
import type { Queryable } from '../db/index.js';
import { decryptSecret, encryptSecret } from '../secrets.js';
import type { Bot } from './api.js';

type Status = 'NOT_CONFIGURED' | 'CONNECTED' | 'DISCONNECTED' | 'PAUSED';
interface Connection { status: Status; detail: string; bot: Bot | null; paused: boolean; offset: number | null; secret: string | null; updatedAt: Date; lastEventAt: Date | null }

export async function readConnection(q: Queryable): Promise<Connection> {
  const { rows } = await q.query(`SELECT status, status_detail, config, credentials_encrypted, updated_at, last_event_at FROM integrations WHERE id = 'TELEGRAM'`);
  const r = rows[0]!;
  return { status: r.status, detail: r.status_detail, bot: r.config.bot ?? null, paused: r.config.paused === true, offset: r.config.offset ?? null, secret: r.credentials_encrypted, updatedAt: r.updated_at, lastEventAt: r.last_event_at };
}

export const openToken = (c: Connection, config: Pick<Config, 'ENCRYPTION_KEY'>) => decryptSecret(c.secret!, config.ENCRYPTION_KEY, 'TELEGRAM');

export async function saveConnection(q: Queryable, config: Pick<Config, 'ENCRYPTION_KEY'>, token: string, bot: Bot): Promise<void> {
  await q.query(`UPDATE integrations SET status = 'CONNECTED', status_detail = $1, config = $2, credentials_encrypted = $3, updated_at = now() WHERE id = 'TELEGRAM'`,
    [`Reading as @${bot.username}`, { bot: { id: bot.id, username: bot.username } }, encryptSecret(token, config.ENCRYPTION_KEY, 'TELEGRAM')]);
}

export async function removeConnection(q: Queryable): Promise<void> {
  await q.query(`UPDATE integrations SET status = 'NOT_CONFIGURED', status_detail = '', config = '{}', credentials_encrypted = NULL, updated_at = now() WHERE id = 'TELEGRAM'`);
}

export async function setPaused(q: Queryable, paused: boolean): Promise<void> {
  await q.query(`UPDATE integrations SET config = config || jsonb_build_object('paused', $1::boolean) WHERE id = 'TELEGRAM'`, [paused]);
}

/** Both writes apply only while the same bot is still connected, so a slow answer cannot touch its replacement. */
export async function setStatus(q: Queryable, botId: number, status: Status, detail: string): Promise<void> {
  await q.query(`UPDATE integrations SET status = $2, status_detail = $3, updated_at = now() WHERE id = 'TELEGRAM' AND (config->'bot'->>'id')::bigint = $1`, [botId, status, detail]);
}
export async function setOffset(q: Queryable, botId: number, offset: number | null): Promise<void> {
  await q.query(`UPDATE integrations SET config = config || jsonb_build_object('offset', $2::bigint), last_event_at = CASE WHEN $2::bigint IS NULL THEN last_event_at ELSE now() END
    WHERE id = 'TELEGRAM' AND (config->'bot'->>'id')::bigint = $1`, [botId, offset]);
}

const CHAT = `chat_id AS id, type, title, status, can_read AS "canRead", last_message_at AS "lastMessageAt"`;
export async function listChats(q: Queryable): Promise<TelegramChat[]> {
  return (await q.query<TelegramChat>(`SELECT ${CHAT} FROM telegram_chats ORDER BY array_position(ARRAY['NEW','ALLOWED','BLOCKED'], status), created_at DESC`)).rows;
}
export async function getChat(q: Queryable, id: string): Promise<TelegramChat | undefined> {
  return (await q.query<TelegramChat>(`SELECT ${CHAT} FROM telegram_chats WHERE chat_id = $1`, [id])).rows[0];
}

/** What the dashboard may know. The token is never part of it. */
export async function telegramSource(q: Queryable): Promise<TelegramSource> {
  const c = await readConnection(q);
  return { status: c.status, detail: c.detail, bot: c.bot?.username ?? null, paused: c.paused, lastEventAt: c.lastEventAt?.toISOString() ?? null, chats: await listChats(q) };
}
