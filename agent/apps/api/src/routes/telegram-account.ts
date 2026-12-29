import type { AccountChat, TelegramAccount } from '@agent/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import type { Bus } from '../bus.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { HttpError } from '../errors.js';
import { openAccount as realAccount, type Account, type ApiKeys, type OpenAccount } from '../telegram/account.js';
import { accountView, chooseChat, openSignIn, pauseAccount, readAccount, removeAccount, saveSignIn } from '../telegram/account-store.js';
import { TelegramError } from '../telegram/api.js';

const start = z.object({
  apiId: z.coerce.number('The API ID is a number.').int('The API ID is a number.').positive('The API ID is a number.').max(2_147_483_647, 'The API ID is a shorter number.'),
  apiHash: z.string().trim().regex(/^[0-9a-fA-F]{32}$/, 'The API hash has 32 letters and digits.'),
  phone: z.string().transform((s) => s.replace(/[\s().-]/g, '')).pipe(z.string().regex(/^\+\d{7,15}$/, 'Write the phone number with + and the country code.')),
}).strict();
/** A sign-in that is not finished by then is forgotten. */
const LOGIN_MS = 10 * 60_000;
const MAX_TRIES = 5;

interface Login { account: Account; keys: ApiKeys; phone: string; hash: string; sentTo: string; step: 'CODE' | 'PASSWORD'; tries: number; timer: NodeJS.Timeout }

export function telegramAccountRoutes(app: FastifyInstance, { config, db, bus, openAccount = realAccount }: { config: Config; db: Db; bus: Bus; openAccount?: OpenAccount }) {
  const viewer = { preHandler: requireRole('VIEWER') };
  const trader = { preHandler: requireRole('TRADER') };
  const owner = { preHandler: requireRole('OWNER') };
  const strict = { ...owner, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  // Phone number, code and password exist only here, in memory, while signing in.
  let login: Login | null = null;

  const forget = async () => {
    const l = login;
    login = null;
    if (l) { clearTimeout(l.timer); await l.account.close(); }
  };
  app.addHook('onClose', forget);

  const view = () => accountView(db, login && { need: login.step, sentTo: login.sentTo });
  const changed = async (): Promise<TelegramAccount> => {
    bus.publish({ type: 'telegram' });
    bus.publish({ type: 'sources' });
    return view();
  };
  const explain = (e: unknown): never => { throw e instanceof TelegramError ? new HttpError(422, e.message) : e; };

  app.get('/api/sources/telegram-account', viewer, view);

  app.post('/api/sources/telegram-account/start', strict, async (req) => {
    const { phone, ...keys } = start.parse(req.body);
    await forget();
    const account = await openAccount(keys);
    try {
      const { hash, sentTo } = await account.sendCode(phone);
      const timer = setTimeout(() => void forget(), LOGIN_MS);
      timer.unref();
      await forget();
      login = { account, keys, phone, hash, sentTo, step: 'CODE', tries: 0, timer };
    } catch (e) {
      await account.close();
      explain(e);
    }
    return view();
  });

  const finish = async (l: Login, userId: string) => {
    // Stored at once: a sign-in the agent forgot would stay open at Telegram.
    const [session, name] = [await l.account.session(), await l.account.name()];
    const old = await readAccount(db);
    await saveSignIn(db, config, { ...l.keys, session }, name);
    if (old.secret) await endSession(old);
    await audit(db, bus, { category: 'SOURCE', event: 'TELEGRAM_ACCOUNT_CONNECTED', message: 'Signed in with your Telegram account. Nothing is read until a chat is chosen.', actorId: userId });
    await forget();
    return changed();
  };
  const attempt = async (work: (l: Login) => Promise<TelegramAccount>) => {
    const l = login;
    if (!l) throw new HttpError(409, 'The sign-in has expired. Start again.');
    if (++l.tries > MAX_TRIES) { await forget(); throw new HttpError(422, 'Too many wrong attempts. Start again.'); }
    return work(l).catch(explain) as Promise<TelegramAccount>;
  };

  app.post('/api/sources/telegram-account/code', strict, (req) => {
    const { code } = z.object({ code: z.string().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(/^[A-Za-z0-9]{3,12}$/, 'Enter the code from Telegram.')) }).strict().parse(req.body);
    return attempt(async (l) => {
      if (l.step !== 'CODE') throw new HttpError(409, 'The code was already accepted.');
      if ((await l.account.signIn(l.phone, l.hash, code)) === 'DONE') return finish(l, req.user!.id);
      l.step = 'PASSWORD';
      l.tries = 0;
      return view();
    });
  });

  app.post('/api/sources/telegram-account/password', strict, (req) => {
    const { password } = z.object({ password: z.string().min(1, 'Enter your password.').max(500) }).strict().parse(req.body);
    return attempt(async (l) => {
      if (l.step !== 'PASSWORD') throw new HttpError(409, 'Enter the code first.');
      await l.account.checkPassword(password);
      return finish(l, req.user!.id);
    });
  });

  app.post('/api/sources/telegram-account/cancel', owner, async () => { await forget(); return view(); });

  const withAccount = async <T>(work: (a: Account) => Promise<T>): Promise<T> => {
    const row = await readAccount(db);
    if (!row.secret) throw new HttpError(409, 'Sign in first.');
    const { session, ...keys } = openSignIn(row, config);
    const account = await openAccount(keys, session).catch(explain) as Account;
    try { return await work(account); } catch (e) { return explain(e); } finally { await account.close(); }
  };
  const endSession = async (row: Awaited<ReturnType<typeof readAccount>>): Promise<boolean> => {
    try {
      const { session, ...keys } = openSignIn(row, config);
      const account = await openAccount(keys, session);
      try { await account.signOut(); } finally { await account.close(); }
      return true;
    } catch (e) {
      return e instanceof TelegramError && e.kind === 'AUTH'; // Already ended.
    }
  };

  /** The names are shown to the owner once and never stored. */
  app.get('/api/sources/telegram-account/chats', owner, async (): Promise<{ chats: AccountChat[] }> =>
    ({ chats: (await withAccount((a) => a.chats())).map(({ id, type, title }) => ({ id, type, title })) }));

  app.put('/api/sources/telegram-account/chat', owner, async (req) => {
    const { id } = z.object({ id: z.string().regex(/^-?\d{1,20}$/) }).strict().parse(req.body);
    const chat = (await withAccount((a) => a.chats())).find((c) => c.id === id);
    if (!chat) throw new HttpError(404, 'This chat was not found in your account.');
    const { peer, title, type, lastId } = chat;
    await chooseChat(db, { id, title: title.toWellFormed().replaceAll('\0', ''), type, peer, after: lastId, last: lastId });
    await audit(db, bus, { category: 'SOURCE', event: 'TELEGRAM_CHAT_CHOSEN', message: `Your Telegram account now reads ${title}, and no other chat`, actorId: req.user!.id });
    return changed();
  });

  app.put('/api/sources/telegram-account/paused', trader, async (req) => {
    const { paused } = z.object({ paused: z.boolean() }).strict().parse(req.body);
    if (!(await readAccount(db)).chat) throw new HttpError(409, 'Choose a chat first.');
    await pauseAccount(db, paused);
    await audit(db, bus, { category: 'SOURCE', event: 'TELEGRAM_PAUSE_CHANGED', message: paused ? 'Telegram account pause requested' : 'Telegram account resume requested', actorId: req.user!.id });
    return changed();
  });

  app.post('/api/sources/telegram-account/disconnect', owner, async (req): Promise<TelegramAccount & { ended: boolean }> => {
    await forget();
    const row = await readAccount(db);
    // Removed first, so that the reader stops even when Telegram is away.
    await removeAccount(db);
    const ended = row.secret ? await endSession(row) : true;
    await audit(db, bus, { level: ended ? 'INFO' : 'WARN', category: 'SOURCE', event: 'TELEGRAM_ACCOUNT_REMOVED', actorId: req.user!.id,
      message: ended ? 'Signed out of your Telegram account and deleted the saved sign-in' : 'The saved sign-in was deleted, but Telegram could not be told. End "AurumDesk Agent" in Telegram under Settings, Devices.' });
    return { ...(await changed()), ended };
  });
}
