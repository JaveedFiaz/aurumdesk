import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { transaction, type Db, type Queryable } from './db/index.js';
import { HttpError } from './errors.js';

/**
 * One encrypted file with the whole database. Each row travels as the text PostgreSQL wrote, so no number is rounded.
 * The file opens only with the agent's own ENCRYPTION_KEY. Layout: mark, 12 bytes iv, encrypted gzip, 16 bytes tag.
 */
const MARK = Buffer.from('AURUMBK1');
const key = (base64: string) => createHmac('sha256', Buffer.from(base64, 'base64')).update('aurumdesk-backup').digest();
/** Signed-in browsers are left out. The migrations are listed in the header instead. */
const SKIP = ['sessions', 'schema_migrations'];
interface Header { made: string; migrations: string[]; tables: Record<string, string[]> }

async function columns(q: Queryable): Promise<Record<string, string[]>> {
  const { rows } = await q.query<{ t: string; cols: string[] }>(`SELECT c.relname AS t, array_agg(a.attname::text ORDER BY a.attnum) AS cols FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
    WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND NOT c.relname = ANY($1) GROUP BY c.relname ORDER BY c.relname`, [SKIP]);
  return Object.fromEntries(rows.map((r) => [r.t, r.cols]));
}
const migrations = async (q: Queryable) => (await q.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name')).rows.map((r) => r.name);
const id = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Everything as it was at one moment, however long the download takes. `done` runs after the last byte was read. */
export function makeBackup(db: Db, encryptionKey: string, done: () => Promise<void> = async () => {}): Readable {
  async function* lines() {
    const c = await db.connect();
    const quiet = () => {};
    c.on('error', quiet);
    let ok = false;
    try {
      await c.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const header: Header = { made: new Date().toISOString(), migrations: await migrations(c), tables: await columns(c) };
      yield `${JSON.stringify(header)}\n`;
      for (const t of Object.keys(header.tables)) {
        yield `#${t}\n`;
        await c.query(`DECLARE rows CURSOR FOR SELECT row_to_json(x)::text AS r FROM ${id(t)} x`);
        for (;;) {
          const { rows } = await c.query<{ r: string }>(`FETCH ${t === 'media_assets' ? 5 : 200} FROM rows`);
          if (!rows.length) break;
          yield rows.map((r) => `${r.r}\n`).join('');
        }
        await c.query('CLOSE rows');
      }
      yield '#end\n';
      await c.query('COMMIT');
      ok = true;
    } finally {
      c.off('error', quiet);
      c.release(!ok);
    }
  }
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(encryptionKey), iv);
  async function* file() {
    yield Buffer.concat([MARK, iv]);
    const gzip = createGzip(), feeding = pipeline(Readable.from(lines()), gzip);
    feeding.catch(() => {}); // Reported by the loop below.
    for await (const part of gzip) yield cipher.update(part as Buffer);
    await feeding;
    yield Buffer.concat([cipher.final(), cipher.getAuthTag()]);
    await done();
  }
  return Readable.from(file(), { objectMode: false });
}

const LIMIT = 1024 ** 3;

/** Loads a backup into an agent without an owner. Nothing is applied until the whole file is proven intact, and then all or nothing. */
export async function restoreBackup(db: Db, encryptionKey: string, upload: Readable): Promise<{ made: string; rows: number }> {
  const name = path.join(tmpdir(), `restore-${randomUUID()}`), plain = `${name}.gz`;
  try {
    let size = 0;
    await pipeline(upload, new Transform({ transform(c: Buffer, _e, cb) { size += c.length; cb(size > LIMIT ? new HttpError(413, 'This file is too large.') : null, c); } }), createWriteStream(name, { mode: 0o600 }));
    const { size: length } = await stat(name), notOurs = new HttpError(400, 'This is not a complete backup file of this agent.');
    if (length < MARK.length + 12 + 16) throw notOurs;
    const f = await open(name), head = Buffer.alloc(MARK.length + 12), tag = Buffer.alloc(16);
    try { await f.read(head, 0, head.length, 0); await f.read(tag, 0, 16, length - 16); } finally { await f.close(); }
    if (!head.subarray(0, MARK.length).equals(MARK)) throw notOurs;
    const decipher = createDecipheriv('aes-256-gcm', key(encryptionKey), head.subarray(MARK.length), { authTagLength: 16 });
    decipher.setAuthTag(tag);
    try { await pipeline(createReadStream(name, { start: head.length, end: length - 17 }), decipher, createWriteStream(plain, { mode: 0o600 })); }
    catch { throw new HttpError(400, 'The backup is damaged, or it was made with another ENCRYPTION_KEY.'); }
    return await transaction(db, (tx) => load(tx, plain));
  } finally {
    await Promise.all([name, plain].map((n) => rm(n, { force: true })));
  }
}

async function load(tx: Queryable, file: string): Promise<{ made: string; rows: number }> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('aurumdesk-agent:setup'))");
  if ((await tx.query('SELECT 1 FROM users LIMIT 1')).rows.length) throw new HttpError(409, 'This agent already has an owner. A backup can only be loaded into an empty one.');
  const here = await columns(tx), all = Object.keys(here), known = await migrations(tx);
  // Rows arrive in any order: the links between tables are taken off, and put back and checked at the end.
  const { rows: links } = await tx.query<{ t: string; name: string; def: string }>("SELECT conrelid::regclass::text AS t, conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype='f' AND connamespace='public'::regnamespace");
  for (const l of links) await tx.query(`ALTER TABLE ${l.t} DROP CONSTRAINT ${id(l.name)}`);
  for (const t of all) await tx.query(`ALTER TABLE ${id(t)} DISABLE TRIGGER USER`);
  await tx.query(`TRUNCATE sessions, ${all.map(id).join(', ')}`);

  let header: Header | undefined, table = '', rows = 0, batch: string[] = [], bytes = 0, complete = false;
  const flush = async () => {
    if (!batch.length) return;
    const cols = header!.tables[table]!.map(id).join(', ');
    await tx.query(`INSERT INTO ${id(table)} (${cols}) OVERRIDING SYSTEM VALUE SELECT ${cols} FROM json_populate_recordset(NULL::${id(table)}, $1::json)`, [`[${batch.join(',')}]`]);
    rows += batch.length;
    batch = [];
    bytes = 0;
  };
  for await (const line of createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity })) {
    if (!header) {
      header = JSON.parse(line) as Header;
      if (header.migrations.some((m) => !known.includes(m)) || Object.entries(header.tables).some(([t, cols]) => !here[t] || cols.some((c) => !here[t]!.includes(c)))) throw new HttpError(409, 'This backup comes from a newer version of the agent. Update the agent first.');
      continue;
    }
    if (line === '#end') { await flush(); complete = true; break; }
    if (line.startsWith('#')) {
      await flush();
      table = line.slice(1);
      if (!header.tables[table]) throw new HttpError(400, 'This is not a complete backup file of this agent.');
      continue;
    }
    batch.push(line);
    bytes += line.length;
    if (batch.length >= 200 || bytes > 4_000_000) await flush();
  }
  if (!header || !complete) throw new HttpError(400, 'This is not a complete backup file of this agent.');

  for (const l of links) await tx.query(`ALTER TABLE ${l.t} ADD CONSTRAINT ${id(l.name)} ${l.def}`);
  for (const t of all) await tx.query(`ALTER TABLE ${id(t)} ENABLE TRIGGER USER`);
  const { rows: counters } = await tx.query<{ t: string; c: string }>("SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema='public' AND is_identity='YES'");
  for (const { t, c } of counters) await tx.query(`SELECT setval(pg_get_serial_sequence($1, $2), coalesce(max(${id(c)}), 0) + 1, false) FROM ${id(t)}`, [`public.${id(t)}`, c]);
  // Trading never resumes by itself after a restore.
  await tx.query('UPDATE settings SET new_trading_enabled=false, demo_orders=false, updated_at=now()');
  await tx.query("INSERT INTO audit_logs (level, category, event, message) VALUES ('WARN','SYSTEM','BACKUP_RESTORED',$1)", [`Backup of ${header.made.slice(0, 16).replace('T', ' ')} UTC restored. New trading is off until you turn it on`]);
  return { made: header.made, rows };
}

/** The last backup that was completely fetched, and whether the program on the PC should fetch one now. */
export class Backups {
  private checkedAt = 0;
  private triedAt = 0;
  private due = false;
  constructor(private readonly db: Db) {}
  async last(): Promise<{ at: string; where: 'PC' | 'DOWNLOAD' } | null> {
    return (await this.db.query("SELECT created_at AS at, data->>'where' AS where FROM audit_logs WHERE event='BACKUP_MADE' ORDER BY id DESC LIMIT 1")).rows[0] ?? null;
  }
  async wanted(): Promise<boolean> {
    const now = Date.now();
    if (now - this.checkedAt > 60_000) {
      this.checkedAt = now;
      this.due = !(await this.db.query("SELECT 1 FROM audit_logs WHERE event='BACKUP_MADE' AND data->>'where'='PC' AND created_at > now() - interval '24 hours' LIMIT 1")).rowCount;
    }
    if (!this.due || now - this.triedAt < 3_600_000) return false;
    this.triedAt = now;
    return true;
  }
  made(): void { this.due = false; }
}
