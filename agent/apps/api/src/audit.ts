import type { LogCategory, LogEntry, LogLevel } from '@agent/shared';
import type { Bus } from './bus.js';
import type { Queryable } from './db/index.js';
import { redact } from './secrets.js';

export interface AuditInput {
  level?: LogLevel;
  category: LogCategory;
  event: string;
  message: string;
  actorId?: string | null;
  data?: Record<string, unknown>;
}

const SELECT = `SELECT a.id::text, a.level, a.category, a.event, a.message, u.username AS actor, a.data, a.created_at AS "createdAt"`;

/** Writes the record. Inside a transaction, publish the returned entry only after commit. */
export async function writeAudit(q: Queryable, a: AuditInput): Promise<LogEntry> {
  const { rows } = await q.query<LogEntry>(
    `WITH a AS (INSERT INTO audit_logs (level, category, event, message, actor_id, data)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *)
     ${SELECT} FROM a LEFT JOIN users u ON u.id = a.actor_id`,
    [a.level ?? 'INFO', a.category, a.event, a.message, a.actorId ?? null, redact(a.data ?? {})],
  );
  return rows[0]!;
}

/** For events that happen outside a transaction. A failure is reported, never swallowed, and never thrown. */
export async function audit(q: Queryable, bus: Bus, a: AuditInput): Promise<void> {
  try {
    bus.publish({ type: 'log', payload: await writeAudit(q, a) });
  } catch (e) {
    console.error(`[audit] could not store "${a.event}: ${a.message}":`, (e as Error).message);
  }
}

export async function listAudit(
  q: Queryable,
  f: { level?: LogLevel; category?: LogCategory; before?: string; limit: number },
): Promise<LogEntry[]> {
  const { rows } = await q.query<LogEntry>(
    `${SELECT} FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE ($1::text IS NULL OR a.level = $1) AND ($2::text IS NULL OR a.category = $2)
       AND ($3::bigint IS NULL OR a.id < $3)
     ORDER BY a.id DESC LIMIT $4`,
    [f.level ?? null, f.category ?? null, f.before ?? null, f.limit],
  );
  return rows;
}
