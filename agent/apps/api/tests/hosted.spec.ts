import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { client, KEY, OWNER, startApp, TEST_DB, TEST_REDIS, testConfig } from './helpers.js';

const URL_ = 'https://agent.example.com', CODE = 'a-long-one-time-setup-code-123', RESET = 'a-different-long-reset-code-456';
const web = { host: 'agent.example.com', origin: URL_ };
let ctx: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => { ctx = await startApp({ env: { PUBLIC_URL: URL_, SETUP_CODE: CODE, RESET_CODE: RESET } }); });
afterAll(() => ctx.close());

describe('on a hosting service', () => {
  it('does not start without a setup code or without https', () => {
    const env = { DATABASE_URL: TEST_DB, REDIS_URL: TEST_REDIS, ENCRYPTION_KEY: KEY };
    expect(() => loadConfig({ ...env, PUBLIC_URL: URL_ })).toThrow(/SETUP_CODE/);
    expect(() => loadConfig({ ...env, PUBLIC_URL: URL_, SETUP_CODE: 'short' })).toThrow(/24 characters/);
    expect(() => loadConfig({ ...env, PUBLIC_URL: 'http://agent.example.com', SETUP_CODE: CODE })).toThrow(/https/);
  });
  it('lets only the holder of the setup link create the owner, once, with a secure cookie', async () => {
    const api = client(ctx.app);
    expect((await api('POST', '/api/auth/setup', OWNER, web)).status).toBe(403);
    expect((await api('POST', '/api/auth/setup', { ...OWNER, code: 'wrong' }, web)).status).toBe(403);
    const done = await api('POST', '/api/auth/setup', { ...OWNER, code: CODE }, web);
    expect(done.status).toBe(200);
    expect(done.headers['set-cookie']).toMatch(/Secure/);
    expect(done.headers['strict-transport-security']).toBeDefined();
    expect(done.headers['content-security-policy']).toContain('wss://agent.example.com');
    expect((await api('POST', '/api/auth/setup', { ...OWNER, username: 'other', code: CODE }, web)).status).toBe(409);
    // Everything else stays shut without a sign-in, and to other addresses and sites.
    for (const url of ['/api/overview', '/api/positions?state=open', '/api/exness/program', '/api/logs']) expect((await api('GET', url, undefined, web)).status, url).toBe(401);
    expect((await api('GET', '/api/auth/session', undefined, { host: 'localhost:4000' })).status).toBe(403);
    expect((await api('POST', '/api/auth/login', OWNER, { ...web, origin: 'https://evil.test' })).status).toBe(403);
    expect((await api('GET', '/api/health', undefined, { host: '10.0.0.1:10000' })).body).not.toHaveProperty('error');
    const mine = client(ctx.app, done.cookie);
    expect((await mine('GET', '/api/overview', undefined, web)).body).toMatchObject({ hosted: true });
  });
  it('gives the owner a program for the PC with this address and its own key', async () => {
    const { cookie } = await client(ctx.app)('POST', '/api/auth/login', OWNER, web);
    const res = await ctx.app.inject({ url: '/api/exness/program', headers: { ...web, cookie } });
    expect(res.headers['content-disposition']).toContain('exness-on.bat');
    expect(res.body).toContain(`$env:AURUM_URL = '${URL_}'`);
    expect(res.body).toContain('import MetaTrader5 as mt5');
    expect(res.body).not.toMatch(/__(URL|TOKEN|PROGRAM)__/);
    expect(res.body.replaceAll('\r\n', '')).not.toContain('\n');
    expect(/^[\x00-\x7f]*$/.test(res.body)).toBe(true); // Windows PowerShell 5.1 reads other characters wrongly
    expect(res.body).not.toContain(KEY);
    const token = /AURUM_TOKEN = '([0-9a-f]{64})'/.exec(res.body)![1];
    const deliver = await ctx.app.inject({ method: 'POST', url: '/api/exness/prices', headers: { host: web.host, authorization: `Bearer ${token}` }, payload: { problem: 'test' } });
    expect(deliver.statusCode).toBe(200);
  });
  it('trades in that program on a demo account only, and never signs in or names the account', async () => {
    const { priceProgram } = await import('../src/exness/program.js');
    const text = await priceProgram(testConfig());
    expect(text).not.toMatch(/mt5\.login|password=/);
    expect(text.match(/mt5\.order_send/g)).toHaveLength(1);
    expect(text.match(/a\.trade_mode != mt5\.ACCOUNT_TRADE_MODE_DEMO/g)).toHaveLength(2);
    // The number is used once, for the fingerprint.
    expect(text.match(/\.login\b/g)).toHaveLength(1);
    // The program's own tests, against the stand-in for MetaTrader 5.
    execFileSync('python3', ['-B', fileURLToPath(new URL('../../../bridge/test_exness.py', import.meta.url))], { stdio: 'pipe' });
    expect(text).toContain("http://127.0.0.1:4000");
  });
  it('gives the owner a new sign-in only with the reset code, and signs every device out', async () => {
    const api = client(ctx.app), next = { username: 'new-name', password: 'a brand new password 9' };
    const { cookie } = await api('POST', '/api/auth/login', OWNER, web);
    for (const code of ['wrong', CODE]) expect((await api('POST', '/api/auth/reset', { ...next, code }, web)).status).toBe(403);
    expect((await api('POST', '/api/auth/reset', { ...next, password: 'short', code: RESET }, web)).status).toBe(400);
    expect((await api('POST', '/api/auth/login', OWNER, web)).status).toBe(200);
    const done = await api('POST', '/api/auth/reset', { ...next, code: ` ${RESET} ` }, web);
    expect(done).toMatchObject({ status: 200, body: { user: { username: 'new-name', role: 'OWNER' } } });
    expect((await client(ctx.app, cookie)('GET', '/api/auth/session', undefined, web)).body.user).toBeNull();
    expect((await api('POST', '/api/auth/login', OWNER, web)).status).toBe(401);
    expect((await api('POST', '/api/auth/login', next, web)).status).toBe(200);
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(1);
  });
});
