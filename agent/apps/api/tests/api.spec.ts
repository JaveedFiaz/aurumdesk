import { DEFAULT_RISK, type LogEntry, type Overview } from '@agent/shared';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { hashPassword } from '../src/passwords.js';
import { client, ORIGIN, OWNER, ownerClient, startApp } from './helpers.js';

type Ctx = Awaited<ReturnType<typeof startApp>>;
let ctx: Ctx | undefined;
const start = async (o?: Parameters<typeof startApp>[0]) => (ctx = await startApp(o));
afterEach(async () => { await ctx?.close(); ctx = undefined; });

describe('sign-in', () => {
  it('creates one owner, even with simultaneous attempts', async () => {
    const { app } = await start();
    const anon = client(app);
    expect((await anon('GET', '/api/auth/session')).body).toEqual({ user: null, needsSetup: true });
    const results = await Promise.all([1, 2, 3].map((n) => anon('POST', '/api/auth/setup', { ...OWNER, username: `owner${n}` })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await anon('GET', '/api/auth/session')).body.needsSetup).toBe(false);
  });

  it('issues a protected cookie, and sign-out ends the session', async () => {
    const { app } = await start();
    await ownerClient(app);
    const r = await client(app)('POST', '/api/auth/login', { ...OWNER, username: 'OWNER' });
    expect(r.headers['set-cookie']).toMatch(/HttpOnly.*SameSite=Strict/);
    const api = client(app, r.cookie);
    expect((await api('GET', '/api/overview')).status).toBe(200);
    await api('POST', '/api/auth/logout');
    expect((await api('GET', '/api/overview')).status).toBe(401);
  });

  it('rejects bad passwords, records them without the password, and limits attempts', async () => {
    const { app, db } = await start();
    await ownerClient(app);
    const anon = client(app);
    const codes: number[] = [];
    for (let i = 0; i < 9; i++) codes.push((await anon('POST', '/api/auth/login', { username: i % 2 ? 'owner' : 'nobody', password: 'wrong-password-1' })).status);
    expect(codes.slice(0, 8).every((c) => c === 401)).toBe(true);
    expect(codes[8]).toBe(429);
    const { rows } = await db.query('SELECT * FROM audit_logs');
    expect(rows.filter((r) => r.event === 'LOGIN_FAILED')).toHaveLength(8);
    expect(JSON.stringify(rows)).not.toContain('wrong-password');
  });

  it('expires idle sessions', async () => {
    const { app, db } = await start();
    const { api } = await ownerClient(app);
    await db.query("UPDATE sessions SET last_seen_at = now() - interval '13 hours'");
    expect((await api('GET', '/api/overview')).status).toBe(401);
  });
});

describe('request protection', () => {
  it('needs a session everywhere except health and sign-in', async () => {
    const { app } = await start();
    const anon = client(app);
    for (const [m, u] of [['GET', '/api/overview'], ['GET', '/api/logs'], ['GET', '/api/settings'], ['PUT', '/api/settings/risk'],
      ['PUT', '/api/settings/mode'], ['PUT', '/api/controls/new-trading'], ['POST', '/api/controls/emergency-stop']] as const) {
      expect((await anon(m, u, m === 'GET' ? undefined : {})).status, u).toBe(401);
    }
    expect((await anon('GET', '/api/health')).body).toEqual({ status: 'ok' });
  });

  it('refuses other sites and rebinding hosts', async () => {
    const { app } = await start();
    const { api } = await ownerClient(app);
    expect((await api('POST', '/api/controls/emergency-stop', undefined, { origin: 'http://evil.test' })).status).toBe(403);
    expect((await api('POST', '/api/controls/emergency-stop', undefined, { origin: 'http://localhost:3000' })).status).toBe(403);
    expect((await api('GET', '/api/overview', undefined, { host: 'evil.test' })).status).toBe(403);
  });

  it('enforces roles', async () => {
    const { app, db } = await start();
    await ownerClient(app);
    const hash = await hashPassword(OWNER.password);
    await db.query("INSERT INTO users (username, password_hash, role) VALUES ('viewer',$1,'VIEWER'),('trader',$1,'TRADER')", [hash]);
    const as = async (username: string) => client(app, (await client(app)('POST', '/api/auth/login', { username, password: OWNER.password })).cookie);
    const viewer = await as('viewer');
    const trader = await as('trader');
    expect((await viewer('GET', '/api/overview')).status).toBe(200);
    expect((await viewer('POST', '/api/controls/emergency-stop')).status).toBe(403);
    expect((await trader('POST', '/api/controls/emergency-stop')).status).toBe(200);
    expect((await trader('POST', '/api/controls/emergency-stop/release')).status).toBe(403);
    expect((await trader('PUT', '/api/settings/risk', DEFAULT_RISK)).status).toBe(403);
  });
});

describe('settings and controls', () => {
  it('starts safe and shows missing data as missing, not zero', async () => {
    const { app } = await start();
    const { api } = await ownerClient(app);
    const o = (await api('GET', '/api/overview')).body as Overview;
    expect(o.settings).toMatchObject({ mode: 'MONITORING', controls: { newTradingEnabled: false, emergencyStop: false }, risk: DEFAULT_RISK });
    expect(o.account).toEqual({ environment: null, currency: null, balance: null, equity: null, freeMargin: null, dailyPnl: null });
    expect(o.components.filter((c) => c.state === 'NOT_CONFIGURED').map((c) => c.id)).toEqual(['telegram_account', 'telegram', 'youtube', 'ai', 'exness']);
  });

  it('never enters live mode, and offers no trading before an engine exists', async () => {
    const { app } = await start();
    const { api } = await ownerClient(app);
    expect((await api('PUT', '/api/settings/mode', { mode: 'LIVE' })).status).toBe(403);
    // "Monitoring only" never trades, and leaving or entering a mode never switches trading on.
    expect((await api('PUT', '/api/controls/new-trading', { enabled: true })).body.error).toMatch(/Monitoring only/);
    expect((await api('PUT', '/api/settings/mode', { mode: 'DEMO_AUTO' })).body).toMatchObject({ mode: 'DEMO_AUTO', controls: { newTradingEnabled: false } });
    expect((await api('PUT', '/api/controls/new-trading', { enabled: true })).body.controls.newTradingEnabled).toBe(true);
    expect((await api('PUT', '/api/settings/mode', { mode: 'MONITORING' })).body).toMatchObject({ mode: 'MONITORING', controls: { newTradingEnabled: false } });
  });

  it('saves risk limits with a before-and-after record', async () => {
    const { app } = await start();
    const { api } = await ownerClient(app);
    const risk = { ...DEFAULT_RISK, riskPerTradePct: 0.1, blockedInstruments: ['BTCUSD'] };
    expect((await api('PUT', '/api/settings/risk', risk)).body.risk).toEqual(risk);
    await api('PUT', '/api/settings/risk', risk); // unchanged: no second record
    const logs = (await api('GET', '/api/logs?category=RISK')).body.logs as LogEntry[];
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actor: 'owner', data: { from: DEFAULT_RISK, to: risk } });
    const bad = await api('PUT', '/api/settings/risk', { ...risk, maxCombinedRiskPct: 0.05 });
    expect(bad.status).toBe(400);
    expect(bad.body.issues[0].path).toBe('maxCombinedRiskPct');
  });

  it('emergency stop disables trading, and releasing does not re-enable it', async () => {
    const { app } = await start();
    const { api } = await ownerClient(app);
    await api('PUT', '/api/settings/mode', { mode: 'DEMO_AUTO' });
    expect((await api('PUT', '/api/controls/new-trading', { enabled: true })).body.controls.newTradingEnabled).toBe(true);
    const stopped = (await api('POST', '/api/controls/emergency-stop')).body.controls;
    expect(stopped).toEqual({ monitoringEnabled: true, newTradingEnabled: false, emergencyStop: true, dailyLockUntil: null });
    expect((await api('PUT', '/api/controls/new-trading', { enabled: true })).status).toBe(409);
    expect((await api('POST', '/api/controls/emergency-stop/release')).body.controls.newTradingEnabled).toBe(false);
  });

  it('emergency stop accepts an empty JSON body, and bad JSON is still refused', async () => {
    const { app } = await start();
    const { api } = await ownerClient(app);
    const json = { 'content-type': 'application/json' };
    expect((await api('POST', '/api/controls/emergency-stop', undefined, json)).body.controls.emergencyStop).toBe(true);
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { host: 'localhost:4000', origin: ORIGIN, ...json }, payload: '{bad' });
    expect(res.statusCode).toBe(400);
  });

  it('says so when the database is unreachable', async () => {
    const { app, db } = await start();
    const { api } = await ownerClient(app);
    const query = db.query;
    db.query = (() => Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))) as never;
    const r = await api('GET', '/api/overview');
    db.query = query;
    expect(r.status).toBe(503);
    expect(r.body.error).toContain('database is not reachable');
  });

  it('emergency stop still works while Redis is down', async () => {
    const { app } = await start({ redisUrl: 'redis://127.0.0.1:1' });
    const { api } = await ownerClient(app);
    const t = Date.now();
    expect((await api('POST', '/api/controls/emergency-stop')).body.controls.emergencyStop).toBe(true);
    expect(Date.now() - t).toBeLessThan(1000);
    expect((await api('GET', '/api/health')).status).toBe(503);
  });

  it('pages through logs without gaps or repeats', async () => {
    const { app, db } = await start();
    const { api } = await ownerClient(app);
    await db.query("INSERT INTO audit_logs (level,category,event,message) SELECT 'INFO','AI','E','m'||g FROM generate_series(1,5) g");
    const first = (await api('GET', '/api/logs?category=AI&limit=3')).body.logs as LogEntry[];
    const rest = (await api('GET', `/api/logs?category=AI&limit=3&before=${first[2]!.id}`)).body.logs as LogEntry[];
    expect([...first, ...rest].map((l) => l.message)).toEqual(['m5', 'm4', 'm3', 'm2', 'm1']);
    expect((await api('GET', '/api/logs?level=BAD')).status).toBe(400);
  });
});

describe('request limit', () => {
  it('counts calls to the agent, not the files of the dashboard', async () => {
    const { app } = await start();
    const get = (url: string) => app.inject({ url, headers: { host: 'localhost:4000' } });
    expect((await get('/logo.svg')).headers['x-ratelimit-limit']).toBeUndefined();
    expect((await get('/api/auth/session')).headers['x-ratelimit-limit']).toBe('600');
  });
});

describe('positions', () => {
  it('lists open and closed paper trades apart, and never demo trades', async () => {
    const { app, db } = await start();
    expect((await client(app)('GET', '/api/positions?state=open')).status).toBe(401);
    const { api } = await ownerClient(app);
    expect((await api('GET', '/api/positions?state=open')).body).toEqual({ positions: [] });
    expect((await api('GET', '/api/positions')).status).toBe(400);
    const id = (await db.query("INSERT INTO instruments (broker, symbol) VALUES ('test','XAUUSD') RETURNING id")).rows[0].id;
    const add = (env: string, open: number, pnl: number, closed: string | null) => db.query(
      `INSERT INTO positions (environment, instrument_id, direction, volume_opened, volume_open, entry_price, stop_loss, take_profit, realized_pnl, opened_at, closed_at)
       VALUES ($1,$2,'BUY',0.02,$3,4320,4311,'{4335,4340}',$4,'2026-01-01T10:00:00Z',$5)`, [env, id, open, pnl, closed]);
    await add('PAPER', 0.02, 0, null);
    await add('PAPER', 0, 12.5, '2026-01-01T11:00:00Z');
    await add('PAPER', 0, -3, '2026-01-01T12:00:00Z');
    await add('DEMO', 0.02, 0, null);
    expect((await api('GET', '/api/positions?state=open')).body.positions).toMatchObject([
      { environment: 'PAPER', symbol: 'XAUUSD', direction: 'BUY', volumeOpen: 0.02, entryPrice: 4320, stopLoss: 4311, takeProfit: [4335, 4340], closedAt: null }]);
    expect((await api('GET', '/api/positions?state=closed')).body.positions.map((p: { realizedPnl: number }) => p.realizedPnl)).toEqual([-3, 12.5]);
  });
});

describe('live updates', () => {
  it('streams changes to signed-in dashboards only', async () => {
    const { app } = await start();
    const { api, cookie } = await ownerClient(app);
    const url = `${await app.listen({ port: 0, host: '127.0.0.1' }).then((u) => u.replace('http', 'ws'))}/api/ws`;
    const connect = (headers: Record<string, string>) => new Promise<WebSocket | number>((resolve) => {
      const ws = new WebSocket(url, { headers: { host: 'localhost:4000', ...headers } });
      ws.on('open', () => resolve(ws));
      ws.on('unexpected-response', (_r, res) => { resolve(res.statusCode!); ws.terminate(); });
      ws.on('error', () => {});
    });
    expect(await connect({ origin: ORIGIN })).toBe(401);
    expect(await connect({ origin: 'http://evil.test', cookie })).toBe(403);
    const ws = (await connect({ origin: ORIGIN, cookie })) as WebSocket;
    const got: { type: string }[] = [];
    const both = new Promise<void>((r) => ws.on('message', (m) => { got.push(JSON.parse(String(m))); if (got.length === 2) r(); }));
    await api('PUT', '/api/controls/monitoring', { enabled: false });
    await both;
    expect(got.map((g) => g.type)).toEqual(['settings', 'log']);
    ws.terminate();
  });
});
