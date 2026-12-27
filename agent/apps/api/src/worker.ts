import { Queue, Worker } from 'bullmq';
import { audit } from './audit.js';
import { Bus } from './bus.js';
import { loadConfig } from './config.js';
import { createDb } from './db/index.js';
import { migrateWhenReady, onShutdown } from './runtime.js';
import { getAiOptions, setAiStatus } from './signals/ai-settings.js';
import { SignalEngine } from './signals/engine.js';
import { HEARTBEAT_KEY } from './status.js';
import { AccountReader } from './telegram/account-reader.js';
import { telegramPictures } from './telegram/pictures.js';
import { TelegramReader } from './telegram/reader.js';
import { LiveWatch } from './youtube/live.js';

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

const engine: SignalEngine = new SignalEngine(db, bus, () => getAiOptions(db, config),
  (error) => setAiStatus(db, error ? 'DISCONNECTED' : 'CONNECTED', error ?? 'Answered the last request'), telegramPictures(db, config, (channelId, media) => account.picture(channelId, media)));
const signalQueue = new Queue('signals', { connection, defaultJobOptions: { removeOnComplete: true, removeOnFail: 50 } });
// One at a time: "move the stop" must never be handled before the signal it refers to.
const signalWorker = new Worker('signals', () => engine.drain(), { connection, concurrency: 1 });

const report = (where: string) => (e: Error) => console.error(`[worker] ${where}:`, e.message);
queue.on('error', report('queue'));
worker.on('error', report('worker'));
signalQueue.on('error', report('signal queue'));
signalWorker.on('error', report('signal worker'));
for (const w of [worker, signalWorker]) w.on('failed', (job, e) => {
  void audit(db, bus, { level: 'ERROR', category: 'SYSTEM', event: 'JOB_FAILED', message: `Background job ${job?.name ?? 'unknown'} failed`, data: { reason: e.message, jobId: job?.id } });
});

const reading = { db, bus, config, engine, onStored: () => { engine.drain().catch(report('signal engine')); } };
const telegram = new TelegramReader(reading);
const account: AccountReader = new AccountReader(reading);
const youtube = new LiveWatch(db, bus, config);
youtube.start();
telegram.start();
account.start();

await queue.upsertJobScheduler('heartbeat', { every: 10_000 }, { name: 'heartbeat' });
await signalQueue.upsertJobScheduler('sweep', { every: 5_000 }, { name: 'sweep' });
await audit(db, bus, { category: 'SYSTEM', event: 'SERVICE_STARTED', message: 'Background worker started' });
console.log('Background worker started');

onShutdown(async () => {
  await Promise.all([telegram.stop(), account.stop(), youtube.stop()]);
  await signalWorker.close();
  await engine.close();
  await signalQueue.close();
  await worker.close();
  await queue.close();
  bus.close();
  await db.end();
});
