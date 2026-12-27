// Starts the built agent on port 4100 with an empty database, for the browser test.
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import pg from 'pg';
import { startFakeMarket } from './fake-market.mjs';
import { startFakeYouTube } from './fake-youtube.mjs';
import { startFakeTelegram } from './fake-telegram.mjs';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://agent:agent@127.0.0.1:55432/agent_test';
if (!new URL(DATABASE_URL).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL must name a database ending in _test');
const db = new pg.Client(DATABASE_URL);
await db.connect();
await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
await db.end();

const telegram = await startFakeTelegram(4101);
const youtube = await startFakeYouTube(4103);
const market = await startFakeMarket(4102);
const env = {
  ...process.env, DATABASE_URL, PORT: '4100', TELEGRAM_API_URL: telegram.url, YOUTUBE_API_URL: youtube.url, GOLD_PRICE_URL: market.url, MARKET_DATA_URL: process.env.REAL_MARKET ? 'https://data-api.binance.vision' : market.url, HOST: '127.0.0.1',
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379',
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  RESET_CODE: 'reset-code-for-the-browser-test',
};
// The real program for the owner's PC, with a stand-in for MetaTrader 5. It waits until the test writes a price.
mkdirSync('test-results', { recursive: true });
const PRICES = 'test-results/prices.json';
rmSync(PRICES, { force: true });
const bridge = spawn('python3', ['bridge/exness_prices.py'], { stdio: 'inherit', env: { ...process.env, PYTHONPATH: 'e2e/fake-mt5', PYTHONDONTWRITEBYTECODE: '1', FAKE_MT5_PRICES: PRICES, AURUM_BACKUPS: 'test-results/backups', AURUM_URL: 'http://127.0.0.1:4100', AURUM_TOKEN: createHmac('sha256', Buffer.alloc(32, 7)).update('exness-price-link').digest('hex') } });
const children = ['server', 'worker'].map((n) => spawn(process.execPath, [`apps/api/dist/${n}.js`], { env, stdio: 'inherit' }));
const stop = () => { children.forEach((c) => c.kill()); bridge.kill(); telegram.close(); market.close(); youtube.close(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
children.forEach((c) => c.on('exit', (code) => { stop(); process.exitCode ||= code ?? 0; }));
