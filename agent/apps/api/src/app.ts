import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { Alerts, type Send } from './alerts.js';
import { audit } from './audit.js';
import { Auth, COOKIE } from './auth.js';
import { Backups } from './backup.js';
import type { Bus } from './bus.js';
import type { Config } from './config.js';
import { DemoEngine } from './demo/engine.js';
import { isConnectionError, type Db } from './db/index.js';
import { HttpError } from './errors.js';
import { authRoutes } from './routes/auth.js';
import { BACKUP_PATH, careRoutes } from './routes/care.js';
import { realtimeRoutes } from './routes/realtime.js';
import { signalRoutes } from './routes/signals.js';
import { streamRoutes } from './routes/stream.js';
import { sourceRoutes } from './routes/sources.js';
import { telegramAccountRoutes } from './routes/telegram-account.js';
import { systemRoutes } from './routes/system.js';
import { Estimates, stayAwake } from './estimate.js';
import { ExnessPrices, isLinkToken } from './exness/link.js';
import { MarketFeed } from './market.js';
import { PaperEngine } from './paper/engine.js';
import { Replays } from './paper/replay.js';
import { RiskEngine } from './risk/engine.js';
import { LINK_PATH, tradingRoutes } from './routes/trading.js';
import { SettingsService } from './settings.js';
import { SignalEngine } from './signals/engine.js';
import type { OpenAccount } from './telegram/account.js';
import { inlineScriptHashes } from './web.js';

export interface AppDeps { config: Config; db: Db; bus: Bus; logger?: boolean; wake?: () => void; aiBaseUrl?: string; openAccount?: OpenAccount; /** For tests. */ push?: Send; restart?: () => void; /** For tests. */ estimateEveryMs?: number }

export async function buildApp({ config, db, bus, logger = false, wake = () => {}, aiBaseUrl, openAccount, push, restart = () => {}, estimateEveryMs }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: logger && { level: 'warn', redact: ['req.headers.cookie', 'req.headers.authorization'] }, bodyLimit: 256 * 1024 });
  const auth = new Auth(db, config);
  app.decorateRequest('user', null);
  // An empty body is valid: the emergency stop must not be refused because a client sent a JSON header with it.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    if (body === '') done(null, undefined);
    else parseJson(req, body as string, done);
  });

  app.setErrorHandler(async (err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: err.issues[0]?.message ?? 'Invalid input', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
    if (err.statusCode === 429) return reply.code(429).send({ error: 'Too many attempts. Wait a minute and try again.' });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    req.log.error(err);
    if (isConnectionError(err)) return reply.code(503).send({ error: 'The database is not reachable. The agent reconnects by itself.' });
    await audit(db, bus, { level: 'ERROR', category: 'SYSTEM', event: 'REQUEST_FAILED', message: `${req.method} ${req.routeOptions.url ?? 'unknown route'} failed`, data: { reason: err.message } });
    return reply.code(500).send({ error: 'The server could not complete this. See System Logs.' });
  });

  const phone = config.PHONE_URL && new URL(config.PHONE_URL).host, hosted = config.PUBLIC_URL && new URL(config.PUBLIC_URL).host;
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        // The text reader for shared streams is WebAssembly. This allows that and no other code from text.
        scriptSrc: ["'self'", "'wasm-unsafe-eval'", ...(config.WEB_DIR ? inlineScriptHashes(config.WEB_DIR) : [])],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        // Written out for the live connection, because older iPhones do not count it as 'self'.
        connectSrc: ["'self'", ...[phone, hosted].filter(Boolean).map((h) => `wss://${h}`)],
        // The price chart. It runs in its own frame and cannot reach this page.
        workerSrc: ["'self'"],
        frameSrc: ['https://www.tradingview-widget.com'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    hsts: config.COOKIE_SECURE,
  });
  await app.register(cookie);
  // The dashboard's own files do not count, or opening pages quickly would block the controls.
  await app.register(rateLimit, { max: 600, timeWindow: '1 minute', allowList: (req) => !req.url.startsWith('/api/') });
  await app.register(websocket, { options: { maxPayload: 4096 } });

  app.addHook('onRequest', async (req) => {
    // Unknown Host: DNS rebinding. Unknown Origin on a change or socket: cross-site request.
    // A hosting service checks the health address by a name of its own. It answers only whether the agent runs.
    if (!(hosted && req.url === '/api/health') && !config.hosts.has(req.headers.host ?? '')) throw new HttpError(403, 'Unknown host.');
    // Tailscale marks requests that came from the public internet ("Funnel") and removes this header from anyone else's.
    // The agent is never public, whatever address such a request claims to be for.
    if (req.headers['tailscale-funnel-request'] !== undefined) throw new HttpError(403, 'The agent cannot be opened from the public internet.');
    if (phone && req.headers.host === phone && !req.headers['tailscale-user-login']) throw new HttpError(403, 'Only your own devices can open the agent.');
    if (req.url === LINK_PATH || req.url === BACKUP_PATH) {
      // The price link is a program on this PC, not a browser: it has a token, and never an Origin or the phone's address.
      if (req.headers.origin !== undefined || req.headers.host === phone || !isLinkToken(req.headers.authorization, config)) throw new HttpError(401, 'This address is only for the Exness price link.');
      return;
    }
    const isSocket = req.headers.upgrade?.toLowerCase() === 'websocket';
    if ((isSocket || !['GET', 'HEAD'].includes(req.method)) && !config.origins.has(req.headers.origin ?? '')) {
      throw new HttpError(403, 'Request from an unknown origin.');
    }
    if (req.url.startsWith('/api/') && !req.url.startsWith('/api/health')) req.user = await auth.resolve(req.cookies[COOKIE]);
  });
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });

  authRoutes(app, auth);
  const engine = new SignalEngine(db, bus);
  const settings = new SettingsService(db, bus), exness = new ExnessPrices(db, bus), replays = new Replays(db, bus);
  const risk = new RiskEngine(db, settings), demo = new DemoEngine(db, bus, risk), backups = new Backups(db), alerts = new Alerts(db, bus, config, push);
  // Paper trading runs here, where the prices arrive. No prices, no trading.
  const paper: PaperEngine = new PaperEngine(db, bus, engine, risk, (broker, symbol, length) => broker === 'EXNESS' ? exness.candles(symbol, length) : estimate.candles(symbol, length), demo);
  const estimate: Estimates = new Estimates(db, bus, paper, exness, { gold: config.GOLD_PRICE_URL, bitcoin: config.MARKET_DATA_URL }, estimateEveryMs);
  exness.use(paper, replays, demo, () => backups.wanted());
  exness.onOtherAccount = async () => { await settings.setDemoOrders(false, null); };
  const stops = [alerts.start(), exness.watch(), estimate.start(), ...(config.KEEP_AWAKE && config.PUBLIC_URL ? [stayAwake(config.PUBLIC_URL)] : [])];
  app.addHook('onClose', async () => stops.forEach((stop) => stop()));
  careRoutes(app, { config, db, bus, alerts, backups, restart });
  systemRoutes(app, { phoneUrl: config.PHONE_URL ?? null, hosted: !!config.PUBLIC_URL, engine, market: new MarketFeed(config.MARKET_DATA_URL), exness, estimate, db, bus, settings });
  tradingRoutes(app, { config, db, bus, paper, demo, exness, estimate, replays, settings });
  signalRoutes(app, { config, db, bus, engine, wake, aiBaseUrl });
  sourceRoutes(app, { config, db, bus });
  streamRoutes(app, { config, db, bus, engine, wake });
  telegramAccountRoutes(app, { config, db, bus, openAccount });
  realtimeRoutes(app, bus, auth);

  if (config.WEB_DIR) await app.register(fastifyStatic, { root: config.WEB_DIR, cacheControl: false,
    // These names change with their content, so a browser never has to ask for them again. Pages are always checked.
    setHeaders: (res, path) => { res.header('cache-control', path.includes('/_next/static/') ? 'public, max-age=31536000, immutable' : path.includes('/ocr/') ? 'public, max-age=604800' : 'no-cache'); } });
  app.setNotFoundHandler((req, reply) => {
    if (config.WEB_DIR && !req.url.startsWith('/api/') && req.method === 'GET') return reply.code(404).sendFile('404.html');
    return reply.code(404).send({ error: 'Not found' });
  });
  return app;
}
