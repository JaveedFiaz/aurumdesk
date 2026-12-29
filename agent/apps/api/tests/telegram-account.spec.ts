import { readFileSync } from 'node:fs';
import { Long, Message, PeersIndex, tl } from '@mtcute/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { SignalEngine } from '../src/signals/engine.js';
import { listMessages, listSignals } from '../src/signals/store.js';
import { listIntegrations } from '../src/status.js';
import { postOf, readable, type Account, type FoundChat, type OpenAccount, type Post } from '../src/telegram/account.js';
import { AccountReader } from '../src/telegram/account-reader.js';
import { TelegramError } from '../src/telegram/api.js';
import { richText } from '../src/telegram/message.js';
import { telegramPictures } from '../src/telegram/pictures.js';
import { client, looseStops, ownerClient, startApp, testConfig } from './helpers.js';

// A stand-in for Telegram. The real service needs a real account.
const HASH = 'ab'.repeat(16);
const PHONE = '+441234567890';
const SESSION = 'the-secret-session';
const PASSWORD = 'my two step password';
const START = { apiId: '12345', apiHash: HASH, phone: '+44 1234 567-890' };
const BUY = 'Gold buy now 4320 SL 4315 TP 4325 4330';
const VIP: FoundChat = { id: '-1001', type: 'CHANNEL', title: 'BBM VIP', lastId: 100, peer: { kind: 'channel', id: 1, accessHash: '9' } };
const ROOM: FoundChat = { id: '-1002', type: 'GROUP', title: 'Room', lastId: 5, peer: { kind: 'channel', id: 2, accessHash: '9' } };
const FAMILY: FoundChat = { id: '77', type: 'PRIVATE', title: 'Family', lastId: 3, peer: { kind: 'user', id: 77, accessHash: '9' } };

let tg: { posts: Record<string, Post[]>; asked: string[]; needPassword: boolean; signedOut: number; open: number; fail: Error | null; chart: Buffer | null };
let ctx: Awaited<ReturnType<typeof startApp>>;
let api: ReturnType<typeof client>;
let engine: SignalEngine;
let reader: AccountReader;

const openAccount: OpenAccount = async (keys, session) => {
  if (session !== undefined && session !== SESSION) throw new Error(`wrong session ${session}`);
  expect(keys).toEqual({ apiId: 12345, apiHash: HASH });
  tg.open++;
  const check = <T>(v: T) => { if (tg.fail) throw tg.fail; return v; };
  const account: Account = {
    sendCode: async (phone) => { check(0); expect(phone).toBe(PHONE); return { hash: 'h', sentTo: 'to your Telegram app' }; },
    signIn: async (_p, _h, code) => { if (code !== '12345') throw new TelegramError('OTHER', 'The code is not correct.'); return tg.needPassword ? 'PASSWORD' : 'DONE'; },
    checkPassword: async (p) => { if (p !== PASSWORD) throw new TelegramError('OTHER', 'The password is not correct.'); },
    name: async () => 'Owner', session: async () => SESSION, chats: async () => check([VIP, ROOM, FAMILY]),
    posts: async (peer, before) => {
      const chat = [VIP, ROOM, FAMILY].find((c) => c.peer.id === peer.id)!;
      tg.asked.push(chat.title);
      return check((tg.posts[chat.id] ?? []).filter((p) => !before || p.id < before.id).sort((a, b) => b.id - a.id).slice(0, 50));
    },
    admins: async () => [500],
    picture: async () => { if (!tg.chart) throw new TelegramError('OTHER', 'The picture is no longer in the message.'); return tg.chart; },
    signOut: async () => { check(0); tg.signedOut++; }, close: async () => { tg.open--; },
  };
  return account;
};

beforeEach(async () => {
  tg = { posts: {}, asked: [], needPassword: false, signedOut: 0, open: 0, fail: null, chart: null };
  ctx = await startApp({ openAccount });
  await looseStops(ctx.db);
  ({ api } = await ownerClient(ctx.app));
  const config = testConfig();
  engine = new SignalEngine(ctx.db, ctx.bus, undefined, undefined, telegramPictures(ctx.db, config, (id, media) => reader.picture(id, media)));
  reader = new AccountReader({ db: ctx.db, bus: ctx.bus, config, engine, onStored: () => {}, openAccount });
  return async () => { await reader.stop(); await engine.close(); await ctx.close(); expect(tg.open).toBe(0); };
});

const URL_ = '/api/sources/telegram-account';
const signIn = async () => { await api('POST', `${URL_}/start`, START); return api('POST', `${URL_}/code`, { code: '1 23-45' }); };
const choose = (c: FoundChat) => api('PUT', `${URL_}/chat`, { id: c.id });
const ready = async (c = VIP) => { await signIn(); await choose(c); };
const post = (id: number, text: string, more: Partial<Post> = {}): Post => ({ id, at: new Date(), edited: 0, senderId: 1, content: { text, doubts: [] }, ...more });
const deliver = async (c: FoundChat, ...posts: Post[]) => {
  tg.posts[c.id] = [...(tg.posts[c.id] ?? []).filter((p) => !posts.some((n) => n.id === p.id)), ...posts];
  const wait = await reader.cycle();
  await engine.drain();
  return wait;
};
const signals = () => listSignals(ctx.db, { limit: 50 });
const messages = () => listMessages(ctx.db, 200);
const state = async () => (await api('GET', URL_)).body;

describe('signing in', () => {
  it('uses the code and the password once, and shows no secret anywhere', async () => {
    tg.needPassword = true;
    expect((await api('POST', `${URL_}/start`, START)).body.step).toEqual({ need: 'CODE', sentTo: 'to your Telegram app' });
    expect((await api('POST', `${URL_}/password`, { password: PASSWORD })).status).toBe(409);
    expect((await api('POST', `${URL_}/code`, { code: '99999' })).body.error).toBe('The code is not correct.');
    expect((await api('POST', `${URL_}/code`, { code: '12345' })).body).toMatchObject({ name: null, step: { need: 'PASSWORD' } });
    expect((await api('POST', `${URL_}/password`, { password: 'wrong' })).body.error).toBe('The password is not correct.');
    const done = await api('POST', `${URL_}/password`, { password: PASSWORD });
    expect(done.body).toMatchObject({ status: 'PAUSED', detail: 'Choose the chat to read', name: 'Owner', chat: null, step: null });
    await choose(VIP);
    await deliver(VIP, post(101, BUY));
    const tables = await Promise.all(['integrations', 'audit_logs', 'source_events'].map((t) => ctx.db.query(`SELECT * FROM ${t}`)));
    const everything = JSON.stringify([done.body, await state(), tables.map((t) => t.rows)]);
    for (const secret of [SESSION, HASH, PASSWORD, '1234567890', 'Family']) expect(everything).not.toContain(secret);
  });

  it('stops guessing, can be cancelled, and explains bad input', async () => {
    expect((await api('POST', `${URL_}/start`, { ...START, phone: '0123' })).body.error).toBe('Write the phone number with + and the country code.');
    expect((await api('POST', `${URL_}/start`, { ...START, apiHash: 'x' })).status).toBe(400);
    await api('POST', `${URL_}/start`, START);
    for (let i = 0; i < 5; i++) await api('POST', `${URL_}/code`, { code: '99999' });
    expect((await api('POST', `${URL_}/code`, { code: '12345' })).body.error).toBe('Too many wrong attempts. Start again.');
    expect((await state()).step).toBeNull();
    expect((await api('POST', `${URL_}/code`, { code: '12345' })).status).toBe(409);
  });

  it('is only for the owner', async () => {
    const anon = client(ctx.app);
    for (const [m, p] of [['GET', ''], ['GET', '/chats'], ['POST', '/start'], ['POST', '/code'], ['PUT', '/chat'], ['POST', '/disconnect']] as const) expect((await anon(m, URL_ + p, m === 'GET' ? undefined : {})).status).toBe(401);
  });

  it('signs out at Telegram too, and says so when that failed', async () => {
    await ready();
    expect((await api('POST', `${URL_}/disconnect`)).body).toMatchObject({ status: 'NOT_CONFIGURED', ended: true, name: null });
    expect(tg.signedOut).toBe(1);
    await signIn();
    tg.fail = new TelegramError('NETWORK', 'away');
    expect((await api('POST', `${URL_}/disconnect`)).body).toMatchObject({ status: 'NOT_CONFIGURED', ended: false });
    expect((await ctx.db.query("SELECT credentials_encrypted c, config FROM integrations WHERE id='TELEGRAM_ACCOUNT'")).rows[0]).toEqual({ c: null, config: {} });
  });
});

describe('reading', () => {
  it('asks for the chosen chat only, from the moment it was chosen', async () => {
    await signIn();
    await reader.cycle();
    expect(tg.asked).toEqual([]); // Signed in is not permission to read.
    expect((await api('GET', `${URL_}/chats`)).body.chats).toEqual([VIP, ROOM, FAMILY].map(({ id, type, title }) => ({ id, type, title })));
    expect((await choose({ ...VIP, id: '-999' })).status).toBe(404);
    await choose(VIP);
    tg.posts[FAMILY.id] = [post(4, 'private')];
    await deliver(VIP, post(100, 'Gold sell now 4400 SL 4410 TP 4380'), post(101, BUY));
    expect(await signals()).toMatchObject([{ source: 'TELEGRAM', channel: 'BBM VIP', status: 'PENDING', instrument: 'XAUUSD', stopLoss: 4315 }]);
    expect(await messages()).toHaveLength(1);
    expect(new Set(tg.asked)).toEqual(new Set(['BBM VIP']));
    expect(await state()).toMatchObject({ status: 'CONNECTED', detail: 'Reading BBM VIP' });
  });

  it('reads edits and replies, and never the same message twice', async () => {
    await ready();
    await deliver(VIP, post(101, BUY));
    await deliver(VIP);
    await reader.stop();
    reader = new AccountReader({ db: ctx.db, bus: ctx.bus, config: testConfig(), engine, onStored: () => {}, openAccount });
    await deliver(VIP);
    expect(await messages()).toHaveLength(1);
    await deliver(VIP, post(101, BUY.replace('4315', '4312'), { edited: 1 }), post(102, 'Move SL to 4318', { replyTo: 101 }));
    expect(await messages()).toHaveLength(3);
    expect((await signals())[0]).toMatchObject({ stopLoss: 4318 });
  });

  it('catches up after an outage without a gap', async () => {
    await ready();
    await deliver(VIP, post(101, 'one'));
    await deliver(VIP, ...Array.from({ length: 130 }, (_, i) => post(102 + i, `message ${i}`)));
    expect(await messages()).toHaveLength(131);
    expect((await ctx.db.query("SELECT config->'chat'->'last' AS l FROM integrations WHERE id='TELEGRAM_ACCOUNT'")).rows[0].l).toBe(231);
  });

  it('counts only administrators in a group', async () => {
    await ready(ROOM);
    await deliver(ROOM, post(6, BUY, { senderId: 9 }), post(7, 'Silver sell now 48.20 SL 48.90 TP 47.10', { senderId: 500 }), post(8, 'Close silver', { senderId: Number(ROOM.id) }));
    expect((await messages()).map((m) => m.text).sort()).toEqual(['Close silver', 'Silver sell now 48.20 SL 48.90 TP 47.10']);
  });

  it('reads the chart in a message', { timeout: 60_000 }, async () => {
    await ready();
    tg.chart = readFileSync(new URL('fixtures/btc-two-plans.jpg', import.meta.url));
    await deliver(VIP, post(101, '', { content: { text: '', doubts: [], media: { type: 'photo', messageId: 101, fileKey: 'k' } } }));
    expect((await signals()).map((s) => [s.instrument, s.status])).toEqual([['BTCUSD', 'NEEDS_APPROVAL'], ['BTCUSD', 'NEEDS_APPROVAL']]);
  });

  it('stops when paused or when monitoring is off', async () => {
    await ready();
    await api('PUT', `${URL_}/paused`, { paused: true });
    await deliver(VIP, post(101, BUY));
    expect(await messages()).toEqual([]);
    expect((await state()).status).toBe('PAUSED');
    await api('PUT', `${URL_}/paused`, { paused: false });
    await deliver(VIP);
    expect(await messages()).toHaveLength(1);
  });

  it('reports problems, waits as long as Telegram asks, and recovers', async () => {
    await ready();
    tg.fail = new TelegramError('NETWORK', 'Telegram could not be reached.');
    await deliver(VIP); await deliver(VIP);
    expect((await state()).status).not.toBe('DISCONNECTED');
    await deliver(VIP);
    expect(await state()).toMatchObject({ status: 'DISCONNECTED', detail: 'Telegram could not be reached.' });
    tg.fail = readable(Object.assign(new tl.RpcError(420, 'FLOOD_WAIT_%d'), { seconds: 120 }));
    expect(await deliver(VIP)).toBe(120_000);
    tg.fail = null;
    await deliver(VIP, post(101, BUY));
    expect((await state()).status).toBe('CONNECTED');
    tg.fail = new tl.RpcError(401, 'AUTH_KEY_UNREGISTERED');
    expect(await deliver(VIP)).toBe(60_000);
    expect((await state()).detail).toBe('Telegram has signed the agent out. Sign in again.');
    expect((await ctx.db.query("SELECT count(*)::int n FROM audit_logs WHERE event = 'SOURCE_DISCONNECTED'")).rows[0].n).toBe(2);
  });

  it('is shown as down when the worker has gone quiet', async () => {
    await ready();
    await deliver(VIP);
    const row = async () => (await listIntegrations(ctx.db)).find((c) => c.id === 'telegram_account');
    expect(await row()).toMatchObject({ state: 'UP' });
    await ctx.db.query("UPDATE integrations SET updated_at = now() - interval '2 minutes' WHERE id = 'TELEGRAM_ACCOUNT'");
    expect(await row()).toMatchObject({ state: 'DOWN' });
  });
});

it('understands messages as Telegram sends them to an account', () => {
  const peers = new PeersIndex();
  peers.chats.set(1, { _: 'channel', id: 1, title: 'BBM VIP', broadcast: true, accessHash: Long.ONE, photo: { _: 'chatPhotoEmpty' }, date: 0 } as unknown as tl.RawChannel);
  const read = (more: object) => postOf(new Message({ _: 'message', id: 7, peerId: { _: 'peerChannel', channelId: 1 }, post: true, date: 1_700_000_000, message: '', ...more } as unknown as tl.RawMessage, peers));
  const document = (mimeType: string, attributes: object[] = []) => ({ media: { _: 'messageMediaDocument', document: { _: 'document', id: Long.ONE, accessHash: Long.ONE, fileReference: new Uint8Array(), date: 0, mimeType, size: 10, dcId: 2, attributes } } });
  expect(read({ message: BUY })).toEqual({ id: 7, at: new Date(1_700_000_000_000), edited: 0, senderId: -1000000000001, content: { text: BUY, doubts: [] } });
  expect(read({ message: BUY, editDate: 1_700_000_005, replyTo: { _: 'messageReplyHeader', replyToMsgId: 3 }, entities: [{ _: 'messageEntityStrike', offset: 0, length: 4 }] }))
    .toMatchObject({ edited: 1_700_000_005_000, replyTo: 3, content: { doubts: ['Part of the message is crossed out.'] } });
  const photo = { _: 'photo', id: Long.ONE, accessHash: Long.ONE, fileReference: new Uint8Array(), date: 0, dcId: 2, sizes: [{ _: 'photoSize', type: 'y', w: 1200, h: 800, size: 100 }] };
  expect(read({ message: 'BTC', media: { _: 'messageMediaPhoto', photo } }).content).toMatchObject({ text: 'BTC', media: { type: 'photo', messageId: 7, fileKey: expect.any(String) } });
  expect(read(document('image/png')).content?.media).toMatchObject({ type: 'photo', mimeType: 'image/png' });
  expect(read(document('audio/ogg', [{ _: 'documentAttributeAudio', voice: true, duration: 3 }])).content?.media).toMatchObject({ type: 'voice message' });
  expect(read({}).content).toBeNull();
});

it('reads the text and crossed-out parts of the newer message format', () => {
  const plain = (text: string) => ({ _: 'textPlain', text });
  expect(richText([{ _: 'pageBlockParagraph', text: { _: 'textConcat', texts: [plain('Gold buy '), { _: 'textStrike', text: plain('4320') }] } }, { _: 'pageBlockTable', rows: [{ cells: [{ text: plain('SL') }, { text: plain('4315') }] }] }]))
    .toEqual({ text: 'Gold buy 4320\nSL 4315 ', struck: true });
});
