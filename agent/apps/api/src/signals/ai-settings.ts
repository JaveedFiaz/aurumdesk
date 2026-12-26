import type { AiModel, AiSettings } from '@agent/shared';
import type { Config } from '../config.js';
import type { Queryable } from '../db/index.js';
import { decryptSecret, encryptSecret } from '../secrets.js';
import type { AiOptions } from './ai.js';

interface Row { config: { enabled: boolean; model: AiModel }; credentials_encrypted: string | null }
const read = async (q: Queryable) => (await q.query<Row>("SELECT config, credentials_encrypted FROM integrations WHERE id = 'AI'")).rows[0]!;

/** The key itself never leaves the server. */
export async function getAiSettings(q: Queryable): Promise<AiSettings> {
  const r = await read(q);
  return { ...r.config, hasKey: r.credentials_encrypted !== null };
}

export async function getAiOptions(q: Queryable, config: Pick<Config, 'ENCRYPTION_KEY'>, evenIfOff = false): Promise<AiOptions | null> {
  const r = await read(q);
  if ((!r.config.enabled && !evenIfOff) || !r.credentials_encrypted) return null;
  return { apiKey: decryptSecret(r.credentials_encrypted, config.ENCRYPTION_KEY, 'AI'), model: r.config.model };
}

export async function saveAiSettings(q: Queryable, config: Pick<Config, 'ENCRYPTION_KEY'>, s: { enabled: boolean; model: AiModel; apiKey?: string | null }): Promise<void> {
  const secret = s.apiKey ? encryptSecret(s.apiKey, config.ENCRYPTION_KEY, 'AI') : null;
  await q.query(`UPDATE integrations SET config = $1, credentials_encrypted = CASE WHEN $2 THEN $3 ELSE credentials_encrypted END, updated_at = now() WHERE id = 'AI'`,
    [{ enabled: s.enabled, model: s.model }, s.apiKey !== undefined, secret]);
}

/** Records what really happened on the last request. Written only when it changes. */
export async function setAiStatus(q: Queryable, status: 'NOT_CONFIGURED' | 'CONNECTED' | 'DISCONNECTED', detail: string): Promise<void> {
  await q.query("UPDATE integrations SET status = $1, status_detail = $2, updated_at = now() WHERE id = 'AI' AND (status, status_detail) IS DISTINCT FROM ($1, $2)", [status, detail]);
}
