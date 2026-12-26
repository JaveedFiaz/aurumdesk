import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { Bus } from '../src/bus.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db/index.js';
import type { OpenAccount } from '../src/telegram/account.js';
import { migrate } from '../src/db/migrate.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://agent:agent@127.0.0.1:55432/agent_test';
export const TEST_REDIS = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379';
export const ORIGIN = 'http://localhost:4000';
export const KEY = Buffer.alloc(32, 7).toString('base64');
export const OWNER = { username: 'owner', password: 'correct horse battery' };

export const testConfig = (over: NodeJS.ProcessEnv = {}) =>
  loadConfig({ DATABASE_URL: TEST_DB, REDIS_URL: TEST_REDIS, ENCRYPTION_KEY: KEY, ...over });

export async function freshDb() {
  // These tests wipe the database, so they only ever run against one named *_test.
  if (!new URL(TEST_DB).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL must name a database ending in _test');
  const db = createDb(TEST_DB);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  return db;
}

export async function startApp(opts: { executionAvailable?: boolean; redisUrl?: string; aiBaseUrl?: string; openAccount?: OpenAccount; env?: NodeJS.ProcessEnv } = {}) {
  const db = await freshDb();
  const bus = new Bus(opts.redisUrl ?? TEST_REDIS);
  if (!opts.redisUrl) await new Promise<void>((r) => (bus.redis.status === 'ready' ? r() : bus.redis.once('ready', () => r())));
  const app = await buildApp({ config: testConfig(opts.env), db, bus, executionAvailable: opts.executionAvailable, aiBaseUrl: opts.aiBaseUrl, openAccount: opts.openAccount });
  return { app, db, bus, close: async () => { await app.close(); bus.close(); await db.end(); } };
}

/** Stop distances so small that they never raise a question. For tests about messages, not about risk. */
export const looseStops = (db: Awaited<ReturnType<typeof freshDb>>) =>
  db.query(`UPDATE settings SET risk = risk || '{"stopDistances":{"XAUUSD":1,"XAGUSD":0.01,"EURUSD":0.0001,"BTCUSD":1}}'`);

export function client(app: FastifyInstance, cookie = '') {
  return async (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.inject({
      method, url, headers: { host: 'localhost:4000', origin: ORIGIN, cookie, ...headers },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    return { status: res.statusCode, body: res.json(), headers: res.headers, cookie: String(res.headers['set-cookie'] ?? '').split(';')[0]! };
  };
}

export async function ownerClient(app: FastifyInstance) {
  const { cookie } = await client(app)('POST', '/api/auth/setup', OWNER);
  return { api: client(app, cookie), cookie };
}
