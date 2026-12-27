import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alertFor } from '../src/alerts.js';
import { buildApp } from '../src/app.js';
import { audit } from '../src/audit.js';
import { makeBackup, restoreBackup } from '../src/backup.js';
import { linkToken } from '../src/exness/link.js';
import { client, KEY, OWNER, ownerClient, startApp, testConfig } from './helpers.js';

let ctx: Awaited<ReturnType<typeof startApp>>, app: Awaited<ReturnType<typeof buildApp>>, api: ReturnType<typeof client>, cookie: string;
const sent: { endpoint: string; payload: string }[] = [];
let answer: number | null = null, restarted = 0;
beforeAll(async () => {
  ctx = await startApp();
  ({ cookie } = await ownerClient(ctx.app));
  app = await buildApp({ config: testConfig({ SETUP_CODE: 'c'.repeat(32), PUBLIC_URL: 'https://agent.example.com' }), db: ctx.db, bus: ctx.bus, restart: () => { restarted++; },
    push: async (d, payload) => { if (answer) throw Object.assign(new Error('gone'), { statusCode: answer }); sent.push({ endpoint: d.endpoint, payload }); } });
  api = client(app, cookie);
});
afterAll(async () => { await app.close(); await ctx.close(); });
const web = { host: 'agent.example.com', origin: 'https://agent.example.com' };
const bytes = async (r: Readable) => Buffer.concat(await r.toArray());
const device = (host: string) => ({ endpoint: `https://${host}/abc`, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }, label: 'Phone' });

describe('phone alerts', () => {
  it('go only to known push services, and carry the message', async () => {
    for (const bad of ['evil.test', 'fcm.googleapis.com.evil.test', 'localhost', '169.254.169.254']) expect((await api('POST', '/api/alerts/devices', device(bad), web)).status, bad).toBe(400);
    expect((await api('POST', '/api/alerts/devices', device('fcm.googleapis.com'), web)).body.devices).toHaveLength(1);
    expect((await api('POST', '/api/alerts/test', undefined, web)).body).toEqual({ sent: 1 });
    await audit(ctx.db, ctx.bus, { category: 'EXECUTION', event: 'DEMO_OPENED', message: 'Demo: bought 0.02 lots of XAUUSD at 4320, stop 4311' });
    await expect.poll(() => sent.length).toBe(2);
    expect(JSON.parse(sent[1]!.payload)).toMatchObject({ title: 'Exness demo: trade opened', body: 'bought 0.02 lots of XAUUSD at 4320, stop 4311', url: '/positions/' });
  });
  it('are not sent for everyday events, and forget a device that is gone', async () => {
    expect(alertFor({ event: 'LOGIN', message: 'x', data: {} })).toBeNull();
    const { rows } = await ctx.db.query('SELECT private_key FROM push_keys');
    expect(rows[0].private_key).not.toContain((await api('GET', '/api/alerts', undefined, web)).body.key);
    answer = 410;
    expect((await api('POST', '/api/alerts/test', undefined, web)).body).toEqual({ sent: 0 });
    answer = null;
    expect((await api('GET', '/api/alerts', undefined, web)).body.devices).toEqual([]);
  });
});

describe('backups', () => {
  it('are for the owner and the program on the PC, encrypted', async () => {
    expect((await app.inject({ url: '/api/backup/file', headers: web })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/exness/backup', headers: { host: web.host, cookie } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/backup/file', headers: { host: web.host, authorization: `Bearer ${linkToken(testConfig())}` } })).statusCode).toBe(401);
    const res = await app.inject({ url: '/api/exness/backup', headers: { host: web.host, authorization: `Bearer ${linkToken(testConfig())}` } });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.subarray(0, 8).toString()).toBe('AURUMBK1');
    expect(res.rawPayload.includes('owner')).toBe(false);
    expect((await api('GET', '/api/backup', undefined, web)).body.last).toMatchObject({ where: 'PC' });
  });

  it('bring everything back into an empty agent, all or nothing', async () => {
    const q = async (sql: string) => (await ctx.db.query(sql)).rows;
    await ctx.db.query(`INSERT INTO instruments (broker, symbol, tick_value) VALUES ('EXNESS','XAUUSDm', 0.123456789012345678901234567890)`);
    await ctx.db.query(`WITH i AS (SELECT id FROM instruments) INSERT INTO positions (environment, instrument_id, direction, volume_opened, volume_open, entry_price, stop_loss, take_profit, opened_at) SELECT 'PAPER', id, 'BUY', 0.02, 0.02, 4320, 4311, '{4335,4345}', now() FROM i`);
    await ctx.db.query('UPDATE settings SET mode=\'DEMO_AUTO\', new_trading_enabled=true, demo_orders=true');
    const file = await bytes(makeBackup(ctx.db, KEY));
    const before = JSON.stringify([await q('SELECT * FROM positions'), await q('SELECT * FROM users'), await q('SELECT * FROM audit_logs ORDER BY id'), await q('SELECT * FROM instruments')]);
    await expect(restoreBackup(ctx.db, KEY, Readable.from(file))).rejects.toThrow(/already has an owner/);

    const { rows: tables } = await ctx.db.query("SELECT string_agg(format('%I', tablename), ',') AS t FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('schema_migrations','settings','integrations')");
    const wipe = () => ctx.db.query(`SET session_replication_role = replica; TRUNCATE ${tables[0].t} CASCADE; SET session_replication_role = origin`);
    await wipe();
    const damaged = Buffer.from(file); damaged[60]! ^= 1;
    await expect(restoreBackup(ctx.db, KEY, Readable.from(damaged))).rejects.toThrow(/damaged/);
    await expect(restoreBackup(ctx.db, KEY, Readable.from(file.subarray(0, 100)))).rejects.toThrow(/damaged/);
    await expect(restoreBackup(ctx.db, KEY, Readable.from(Buffer.from('hello')))).rejects.toThrow(/not a complete/);
    await expect(restoreBackup(ctx.db, Buffer.alloc(32, 8).toString('base64'), Readable.from(file))).rejects.toThrow(/another ENCRYPTION_KEY/);
    expect(await q('SELECT 1 FROM users')).toEqual([]);

    // Over the web: only with the setup code.
    const post = (code: string) => app.inject({ method: 'POST', url: '/api/backup/restore', headers: { ...web, 'content-type': 'application/octet-stream', 'x-setup-code': code }, payload: file });
    expect((await post('wrong')).statusCode).toBe(403);
    const done = await post('c'.repeat(32));
    expect(done.json()).toMatchObject({ rows: expect.any(Number) });
    await expect.poll(() => restarted).toBe(1);

    const again = [await q('SELECT * FROM positions'), await q('SELECT * FROM users'), await q("SELECT * FROM audit_logs WHERE event <> 'BACKUP_RESTORED' ORDER BY id"), await q('SELECT * FROM instruments')];
    expect(JSON.stringify(again)).toBe(before);
    expect((await q('SELECT * FROM settings'))[0]).toMatchObject({ mode: 'DEMO_AUTO', new_trading_enabled: false, demo_orders: false });
    // The protections are back.
    await expect(ctx.db.query('DELETE FROM audit_logs')).rejects.toThrow();
    await expect(ctx.db.query("INSERT INTO deals (position_id, kind, reason, volume, price, executed_at) VALUES (gen_random_uuid(),'OPEN','x',1,1,now())")).rejects.toThrow(/foreign key/);
    expect((await client(app)('POST', '/api/auth/login', OWNER, web)).status).toBe(200);
  });
});
