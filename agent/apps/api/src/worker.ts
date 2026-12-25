import { Queue, Worker } from 'bullmq';
import { audit } from './audit.js';
import { Bus } from './bus.js';
import { loadConfig } from './config.js';
import { createDb } from './db/index.js';
import { migrateWhenReady, onShutdown } from './runtime.js';
import { HEARTBEAT_KEY } from './status.js';

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
await migrateWhenReady(db);
const bus = new Bus(config.REDIS_URL);
const connection = { url: config.REDIS_URL, maxRetriesPerRequest: null };

// The heartbeat travels through the real queue, so a healthy worker proves the whole path works.
const queue = new Queue('system', { connection, defaultJobOptions: { removeOnComplete: 20, removeOnFail: 200 } });
const worker = new Worker('system', async (job) => {
  if (job.name === 'heartbeat') return bus.redis.set(HEARTBEAT_KEY, Date.now(), 'EX', 3600);
  throw new Error(`No handler for job "${job.name}"`);
}, { connection });

const report = (where: string) => (e: Error) => console.error(`[worker] ${where}:`, e.message);
queue.on('error', report('queue'));
worker.on('error', report('worker'));
worker.on('failed', (job, e) => {
  void audit(db, bus, { level: 'ERROR', category: 'SYSTEM', event: 'JOB_FAILED', message: `Background job ${job?.name ?? 'unknown'} failed`, data: { reason: e.message, jobId: job?.id } });
});

await queue.upsertJobScheduler('heartbeat', { every: 10_000 }, { name: 'heartbeat' });
await audit(db, bus, { category: 'SYSTEM', event: 'SERVICE_STARTED', message: 'Background worker started' });
console.log('Background worker started');

onShutdown(async () => {
  await worker.close();
  await queue.close();
  bus.close();
  await db.end();
});
