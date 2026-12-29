import { Queue } from 'bullmq';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { audit } from './audit.js';
import { Bus } from './bus.js';
import { loadConfig } from './config.js';
import { createDb } from './db/index.js';
import { migrateWhenReady, onShutdown } from './runtime.js';
import { startStatusMonitor } from './status.js';

const config = loadConfig();
const built = fileURLToPath(new URL('../../web/out', import.meta.url));
if (!config.WEB_DIR && existsSync(built)) config.WEB_DIR = built;

const db = createDb(config.DATABASE_URL);
await migrateWhenReady(db);
const bus = new Bus(config.REDIS_URL);
// Only a hint to look now: the worker also checks by itself, so nothing is lost while Redis is down.
const signals = new Queue('signals', { connection: { url: config.REDIS_URL, enableOfflineQueue: false, maxRetriesPerRequest: 1 }, defaultJobOptions: { removeOnComplete: true, removeOnFail: 50 } });
signals.on('error', () => {});
const wake = () => { signals.add('drain', {}).catch(() => {}); };
const app = await buildApp({ config, db, bus, logger: true, wake, restart: () => process.kill(process.pid, 'SIGTERM') });
await app.listen({ host: config.HOST, port: config.PORT });
console.log(`Agent API listening on http://${config.HOST}:${config.PORT}${config.WEB_DIR ? '' : ' (dashboard not built)'}`);
await audit(db, bus, { category: 'SYSTEM', event: 'SERVICE_STARTED', message: 'API service started' });
const stopMonitor = startStatusMonitor(db, bus);

onShutdown(async () => {
  stopMonitor();
  await app.close();
  await signals.close();
  bus.close();
  await db.end();
});
