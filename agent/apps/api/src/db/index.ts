import pg from 'pg';

export type Db = pg.Pool;
export type Queryable = Pick<pg.PoolClient, 'query'>;

export function createDb(url: string): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 5000,
    query_timeout: 15_000,
    application_name: 'aurumdesk-agent',
  });
  // An idle connection dropping (database restart) must not crash the process.
  pool.on('error', (e) => console.error('[db] idle connection lost:', e.message));
  return pool;
}

export async function transaction<T>(db: Db, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  const client = await db.connect();
  let broken: Error | undefined;
  // Without a listener, a connection lost mid-transaction would crash the process.
  const onError = (e: Error) => { broken = e; };
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch((r: Error) => { broken = r; });
    throw e;
  } finally {
    client.off('error', onError);
    client.release(broken);
  }
}

/** True when the database could not be reached, as opposed to refusing a statement. */
export function isConnectionError(e: unknown): boolean {
  const { code = '', message = '' } = e as { code?: string; message?: string };
  return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EPIPE', '57P01', '57P03'].includes(code)
    || /connection timeout|timeout exceeded when trying to connect|connection terminated/i.test(message);
}
