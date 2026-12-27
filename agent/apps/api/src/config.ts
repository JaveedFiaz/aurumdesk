import { z } from 'zod';

const bool = z.enum(['0', '1']).default('0').transform((v) => v === '1');

const address = (value: string) => z.string().default(value).refine((v) => {
  const u = URL.parse(v);
  return u?.protocol === 'https:' || (u?.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname));
}, 'must be https, or http on this computer').transform((v) => v.replace(/\/+$/, ''));

const schema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
  REDIS_URL: z.string().regex(/^rediss?:\/\//, 'must be a redis:// URL'),
  /** 32 random bytes, base64. Encrypts broker and source credentials at rest. */
  ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes in base64'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  /** Port the browser uses. Differs from PORT only behind Docker's port mapping. */
  PUBLIC_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  /** Extra browser origins, comma separated (the Next.js dev server uses this). */
  EXTRA_ORIGINS: z.string().default(''),
  /** The PC's private Tailscale address, set by phone-on.bat. */
  PHONE_URL: z.string().regex(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\.ts\.net$/, 'must look like https://pc.example.ts.net').optional(),
  /** The https address when the agent runs on a hosting service instead of the owner's PC. */
  PUBLIC_URL: z.string().regex(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'must look like https://agent.example.com').optional(),
  /** Lets the owner choose a new name and password when they forgot them. */
  RESET_CODE: z.string().min(24, 'must have at least 24 characters').optional(),
  /** Needed once, to create the owner account. Required with PUBLIC_URL, or the first stranger could own the agent. */
  SETUP_CODE: z.string().min(24, 'must have at least 24 characters').optional(),
  /** Must be 1 to listen on anything but loopback. Set only inside a container. */
  ALLOW_NON_LOOPBACK: bool,
  /** Set to 1 when served over HTTPS. */
  COOKIE_SECURE: bool,
  /** Public market data, no key. Only changed for tests. */
  MARKET_DATA_URL: address('https://data-api.binance.vision'),
  /** Public price of real gold, no key. Only changed for tests. */
  GOLD_PRICE_URL: address('https://forex-data-feed.swissquote.com'),
  /** Hosting services put a free agent to sleep without visitors. With 1 it visits itself, which uses up the free hours. */
  KEEP_AWAKE: bool,
  /** Only changed for tests or a self-hosted Bot API server. It receives the bot token. */
  TELEGRAM_API_URL: address('https://api.telegram.org'),
  /** Only changed for tests. It receives the YouTube key. */
  YOUTUBE_API_URL: address('https://www.googleapis.com/youtube/v3'),
  WEB_DIR: z.string().optional(),
});

export type Config = Omit<z.output<typeof schema>, 'EXTRA_ORIGINS' | 'PUBLIC_PORT'> & { origins: Set<string>; hosts: Set<string>; /** Where the owner's PC reaches the agent. */ address: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const present = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const parsed = schema.safeParse(present);
  if (!parsed.success) {
    // Names and reasons only: never echo a value, it may be a secret.
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  const { EXTRA_ORIGINS, PUBLIC_PORT, ...c } = parsed.data;
  if (!['127.0.0.1', '::1', 'localhost'].includes(c.HOST) && !c.ALLOW_NON_LOOPBACK) {
    throw new Error(`Refusing to listen on ${c.HOST}. The agent only listens on this computer unless ALLOW_NON_LOOPBACK=1.`);
  }
  if (c.PUBLIC_URL) {
    if (!c.SETUP_CODE) throw new Error('Refusing to start: PUBLIC_URL needs SETUP_CODE, so that only the owner can create the account.');
    // Only the public address, over https.
    return { ...c, COOKIE_SECURE: true, origins: new Set([c.PUBLIC_URL]), hosts: new Set([new URL(c.PUBLIC_URL).host]), address: c.PUBLIC_URL };
  }
  const ports = new Set([c.PORT, PUBLIC_PORT ?? c.PORT]);
  const origins = new Set<string>();
  for (const p of ports) for (const h of ['localhost', '127.0.0.1']) origins.add(`http://${h}:${p}`);
  for (const o of EXTRA_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)) origins.add(new URL(o).origin);
  if (c.PHONE_URL) origins.add(c.PHONE_URL);
  return { ...c, origins, hosts: new Set([...origins].map((o) => new URL(o).host)), address: `http://127.0.0.1:${PUBLIC_PORT ?? c.PORT}` };
}
