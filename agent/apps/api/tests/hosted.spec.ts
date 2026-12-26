import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { client, KEY, OWNER, startApp, TEST_DB, TEST_REDIS, testConfig } from './helpers.js';

const URL_ = 'https://agent.example.com', CODE = 'a-long-one-time-setup-code-123';
const web = { host: 'agent.example.com', origin: URL_ };
let ctx: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => { ctx = await startApp({ env: { PUBLIC_URL: URL_, SETUP_CODE: CODE } }); });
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
  it('has no way to trade, sign in or name the account in that program', async () => {
    const { priceProgram } = await import('../src/exness/program.js');
    const text = await priceProgram(testConfig());
    expect(text).not.toMatch(/order_|positions_|mt5\.login|\.login\b|password=/);
    expect(text).toContain("http://127.0.0.1:4000");
  });
});
