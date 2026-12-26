import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { DEFAULT_RISK } from '@agent/shared';
import { transaction, type Db } from './index.js';

const DIR = new URL('../../migrations/', import.meta.url);

/** Applies pending migrations, all or nothing. Safe to run from several processes at once. */
export async function migrate(db: Db): Promise<string[]> {
  return transaction(db, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('aurumdesk-agent:migrate'))");
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await tx.query<{ name: string; sha256: string }>('SELECT name, sha256 FROM schema_migrations');
    const done = new Map(rows.map((r) => [r.name, r.sha256]));
    const applied: string[] = [];
    for (const name of (await readdir(DIR)).filter((f) => f.endsWith('.sql')).sort()) {
      // Line endings are normalised so a Windows checkout hashes the same.
      const sql = (await readFile(new URL(name, DIR), 'utf8')).replace(/\r\n/g, '\n');
      const sha256 = createHash('sha256').update(sql).digest('hex');
      const previous = done.get(name);
      if (previous && previous !== sha256) throw new Error(`Migration ${name} was changed after it was applied. Add a new migration instead.`);
      if (previous) continue;
      await tx.query(sql);
      await tx.query('INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)', [name, sha256]);
      applied.push(name);
    }
    await tx.query('INSERT INTO settings (risk) VALUES ($1) ON CONFLICT DO NOTHING', [DEFAULT_RISK]);
    return applied;
  });
}
