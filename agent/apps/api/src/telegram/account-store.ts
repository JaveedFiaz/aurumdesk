import type { TelegramAccount } from '@agent/shared';
import type { Config } from '../config.js';
import type { Queryable } from '../db/index.js';
import { decryptSecret, encryptSecret } from '../secrets.js';
import type { ApiKeys, Peer } from './account.js';

const ID = 'TELEGRAM_ACCOUNT';
type Status = 'NOT_CONFIGURED' | 'CONNECTED' | 'DISCONNECTED' | 'PAUSED';
type Keys = Pick<Config, 'ENCRYPTION_KEY'>;

/** `after`: messages up to this one were there before the owner chose the chat. `last`: the newest one stored. */
export interface ChosenChat { id: string; title: string; type: 'CHANNEL' | 'PRIVATE' | 'GROUP'; peer: Peer; after: number; last: number }
export interface SignIn extends ApiKeys { session: string }
export interface AccountRow { status: Status; detail: string; name: string | null; chat: ChosenChat | null; paused: boolean; secret: string | null; updatedAt: Date; lastEventAt: Date | null }

export async function readAccount(q: Queryable): Promise<AccountRow> {
  const r = (await q.query('SELECT status, status_detail, config, credentials_encrypted, updated_at, last_event_at FROM integrations WHERE id = $1', [ID])).rows[0]!;
  return { status: r.status, detail: r.status_detail, name: r.config.name ?? null, chat: r.config.chat ?? null, paused: r.config.paused === true, secret: r.credentials_encrypted, updatedAt: r.updated_at, lastEventAt: r.last_event_at };
}

export const openSignIn = (row: AccountRow, config: Keys): SignIn => JSON.parse(decryptSecret(row.secret!, config.ENCRYPTION_KEY, ID)) as SignIn;

export async function saveSignIn(q: Queryable, config: Keys, signIn: SignIn, name: string): Promise<void> {
  await q.query("UPDATE integrations SET status = 'PAUSED', status_detail = 'Choose the chat to read', config = $2, credentials_encrypted = $3, last_event_at = NULL, updated_at = now() WHERE id = $1",
    [ID, { name }, encryptSecret(JSON.stringify(signIn), config.ENCRYPTION_KEY, ID)]);
}
export async function removeAccount(q: Queryable): Promise<void> {
  await q.query("UPDATE integrations SET status = 'NOT_CONFIGURED', status_detail = '', config = '{}', credentials_encrypted = NULL, last_event_at = NULL, updated_at = now() WHERE id = $1", [ID]);
}
export async function chooseChat(q: Queryable, chat: ChosenChat): Promise<void> {
  await q.query("UPDATE integrations SET config = config || jsonb_build_object('chat', $2::jsonb, 'paused', false), last_event_at = NULL, updated_at = now() WHERE id = $1 AND credentials_encrypted IS NOT NULL", [ID, JSON.stringify(chat)]);
}
export async function pauseAccount(q: Queryable, paused: boolean): Promise<void> {
  await q.query("UPDATE integrations SET config = config || jsonb_build_object('paused', $2::boolean) WHERE id = $1", [ID, paused]);
}

/** Both apply only while the same sign-in is still stored, so a slow answer cannot touch its replacement. */
export async function setAccountStatus(q: Queryable, secret: string, status: Status, detail: string): Promise<void> {
  await q.query('UPDATE integrations SET status = $3, status_detail = $4, updated_at = now() WHERE id = $1 AND credentials_encrypted = $2', [ID, secret, status, detail]);
}
export async function setLast(q: Queryable, secret: string, chatId: string, last: number): Promise<void> {
  await q.query("UPDATE integrations SET config = jsonb_set(config, '{chat,last}', to_jsonb($4::bigint)), last_event_at = now() WHERE id = $1 AND credentials_encrypted = $2 AND config->'chat'->>'id' = $3", [ID, secret, chatId, last]);
}

/** What the dashboard may know. The sign-in, API keys and phone number are never part of it. */
export async function accountView(q: Queryable, step: TelegramAccount['step']): Promise<TelegramAccount> {
  const r = await readAccount(q);
  return { status: r.status, detail: r.detail, name: r.name, chat: r.chat && { id: r.chat.id, title: r.chat.title, type: r.chat.type }, paused: r.paused, lastEventAt: r.lastEventAt?.toISOString() ?? null, step };
}
