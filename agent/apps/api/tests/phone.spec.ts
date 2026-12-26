import { afterEach, describe, expect, it } from 'vitest';
import { client, OWNER, startApp, testConfig } from './helpers.js';

const PHONE = { host: 'pc.tail1234.ts.net', origin: 'https://pc.tail1234.ts.net' };
const MINE = { 'tailscale-user-login': 'someone' };
let ctx: Awaited<ReturnType<typeof startApp>> | undefined;
afterEach(async () => { await ctx?.close(); ctx = undefined; });

describe('phone access', () => {
  it('is off by default', async () => {
    ctx = await startApp();
    expect(await client(ctx.app)('GET', '/api/auth/session', undefined, { ...PHONE, ...MINE })).toMatchObject({ status: 403, body: { error: 'Unknown host.' } });
    const { cookie } = await client(ctx.app)('POST', '/api/auth/setup', OWNER);
    expect((await client(ctx.app, cookie)('GET', '/api/overview')).body.phoneUrl).toBeNull();
  });

  it('lets the owner\'s devices sign in with a cookie that only travels encrypted', async () => {
    ctx = await startApp({ env: { PHONE_URL: PHONE.origin } });
    const api = client(ctx.app);
    const onPc = await api('POST', '/api/auth/setup', OWNER);
    expect(String(onPc.headers['set-cookie'])).not.toContain('Secure');
    const phone = { ...PHONE, ...MINE };
    expect((await api('GET', '/api/overview', undefined, phone)).status).toBe(401); // Tailscale alone is not a sign-in.
    const login = await api('POST', '/api/auth/login', OWNER, phone);
    expect(String(login.headers['set-cookie'])).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    const signedIn = client(ctx.app, login.cookie);
    const seen = await signedIn('GET', '/api/overview', undefined, phone);
    expect(seen.body.phoneUrl).toBe(PHONE.origin);
    expect(seen.headers['content-security-policy']).toContain("connect-src 'self' wss://pc.tail1234.ts.net");
    expect((await signedIn('POST', '/api/controls/emergency-stop', undefined, phone)).status).toBe(200);
    expect((await signedIn('POST', '/api/controls/emergency-stop', undefined, { ...phone, origin: 'https://other.tail1234.ts.net' })).status).toBe(403);
  });

  it('refuses the public internet, whatever address the request claims', async () => {
    ctx = await startApp({ env: { PHONE_URL: PHONE.origin } });
    const api = client(ctx.app), funnel = { 'tailscale-funnel-request': '?1' };
    for (const h of [{ ...PHONE, ...funnel }, { ...PHONE, ...MINE, ...funnel }, funnel]) {
      expect(await api('GET', '/api/auth/session', undefined, h)).toMatchObject({ status: 403, body: { error: expect.stringContaining('public internet') } });
    }
    expect((await api('GET', '/api/auth/session', undefined, PHONE)).status).toBe(403); // No person behind the device.
  });

  it('accepts only a private Tailscale address', () => {
    for (const PHONE_URL of ['http://pc.tail1234.ts.net', 'https://example.com', 'https://ts.net', 'https://pc.tail1234.ts.net/x', 'https://pc.tail1234.ts.net.evil.com', 'https://*.tail1234.ts.net']) {
      expect(() => testConfig({ PHONE_URL }), PHONE_URL).toThrow(/PHONE_URL/);
    }
    expect(testConfig({ PHONE_URL: '' }).PHONE_URL).toBeUndefined();
  });
});
