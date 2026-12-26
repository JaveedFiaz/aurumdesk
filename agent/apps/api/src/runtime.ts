import { isConnectionError, type Db } from './db/index.js';
import { migrate } from './db/migrate.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** After a reboot the database may still be starting, so connection failures are retried. Anything else is fatal. */
export async function migrateWhenReady(db: Db, attempts = 30): Promise<void> {
  for (let n = 1; ; n++) {
    try {
      const applied = await migrate(db);
      if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);
      return;
    } catch (e) {
      if (!isConnectionError(e) || n >= attempts) throw e;
      console.log(`Waiting for the database (${n}/${attempts})`);
      await sleep(2000);
    }
  }
}

const closers: (() => Promise<void>)[] = [];
/** Runs every `close` once on Ctrl+C or container stop, with a hard limit so shutdown cannot hang. */
export function onShutdown(close: () => Promise<void>): void {
  closers.push(close);
  if (closers.length > 1) return;
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 8000).unref();
    Promise.all(closers.map((c) => c())).then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
