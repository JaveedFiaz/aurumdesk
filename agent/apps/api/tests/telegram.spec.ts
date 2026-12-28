import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startFakeTelegram, TOKEN } from '../../../e2e/fake-telegram.mjs';
import { SignalEngine } from '../src/signals/engine.js';
import { listMessages, listSignals, signalHistory } from '../src/signals/store.js';
import { loadConfig } from '../src/config.js';
import { listIntegrations } from '../src/status.js';
import { contentOf, richText, type TelegramMessage } from '../src/telegram/message.js';
import { telegramPictures } from '../src/telegram/pictures.js';
import { TelegramReader } from '../src/telegram/reader.js';
import { client, looseStops, ownerClient, startApp, testConfig } from './helpers.js';

const VIP = { id: -1001234567890, type: 'channel', title: 'Bullish Bull Master VIP' };
const ME = { id: 555, type: 'private', first_name: 'Owner' };
const BUY = 'Gold buy now 4320 SL 4315 TP 4325 4330';
const now = () => Math.floor(Date.now() / 1000);

let tg: Awaited<ReturnType<typeof startFakeTelegram>>;
let ctx: Awaited<ReturnType<typeof startApp>>;
let api: ReturnType<typeof client>;
let reader: TelegramReader;
let engine: SignalEngine;

beforeAll(async () => { tg = await startFakeTelegram(); });
afterAll(() => tg.close());
beforeEach(async () => {
  Object.assign(tg.state, { updates: [], webhook: '', members: {}, fail: 0, calls: [], files: {} });
  const config = { TELEGRAM_API_URL: tg.url };
  ctx = await startApp({ env: config });
  await looseStops(ctx.db);
  ({ api } = await ownerClient(ctx.app));
  engine = new SignalEngine(ctx.db, ctx.bus, undefined, undefined, telegramPictures(ctx.db, testConfig(config)));
  reader = new TelegramReader({ db: ctx.db, bus: ctx.bus, config: testConfig(config), engine, onStored: () => {} });
  return async () => { await engine.close(); await ctx.close(); };
});

const cycle = () => reader.cycle(new AbortController().signal, 0);
const connect = () => api('PUT', '/api/sources/telegram', { token: TOKEN });
const allow = (chat: { id: number }, allowed = true) => api('PUT', `/api/sources/telegram/chats/${chat.id}`, { allowed });
const deliver = async (...updates: object[]) => { for (const u of updates) tg.state.push(u); await cycle(); await engine.drain(); };
const post = (id: number, text: string, more: object = {}) => ({ channel_post: { message_id: id, date: now(), chat: VIP, text, ...more } });
const edit = (id: number, text: string, more: object = {}) => ({ edited_channel_post: { message_id: id, date: now(), edit_date: now(), chat: VIP, text, ...more } });
const joined = { my_chat_member: { chat: VIP, new_chat_member: { status: 'administrator' } } };
const ready = async () => { await connect(); await deliver(joined); await allow(VIP); };
const signals = () => listSignals(ctx.db, { limit: 50 });
const messages = () => listMessages(ctx.db, 50);
const logs = async (event: string) => (await ctx.db.query('SELECT message FROM audit_logs WHERE event = $1', [event])).rows.map((r) => r.message as string);

describe('connecting', () => {
  it('checks the token, stores it encrypted and never shows it', async () => {
    expect((await api('PUT', '/api/sources/telegram', { token: 'hello' })).status).toBe(400);
    expect((await api('PUT', '/api/sources/telegram', { token: `999999:${'x'.repeat(35)}` })).body.error).toBe('Telegram did not accept the bot token. Nothing was changed.');
    tg.state.webhook = 'https://example.com';
    expect((await connect()).body.error).toMatch(/Another service already uses this bot/);
    tg.state.webhook = '';
    const r = await connect();
    expect(r.body).toMatchObject({ status: 'CONNECTED', bot: 'agent_test_bot', chats: [] });
    tg.state.push(post(1, BUY));
    await cycle();
    const all = await Promise.all(['integrations', 'audit_logs', 'telegram_chats'].map((t) => ctx.db.query(`SELECT * FROM ${t}`)));
    expect(JSON.stringify([r.body, ...all.map((x) => x.rows)])).not.toContain(TOKEN.split(':')[1]);
    expect((await api('POST', '/api/sources/telegram/disconnect')).body).toMatchObject({ status: 'NOT_CONFIGURED', bot: null });
    expect((await ctx.db.query("SELECT credentials_encrypted c FROM integrations WHERE id='TELEGRAM'")).rows[0].c).toBeNull();
  });

  it('needs a signed-in user', async () => {
    const anon = client(ctx.app);
    expect((await anon('GET', '/api/sources/telegram')).status).toBe(401);
    expect((await anon('PUT', '/api/sources/telegram', { token: TOKEN })).status).toBe(401);
  });

  it('only sends the token over a safe connection', () => {
    expect(() => testConfig({ TELEGRAM_API_URL: 'http://evil.example' })).toThrow(/TELEGRAM_API_URL/);
    expect(loadConfig({ DATABASE_URL: 'postgres://x', REDIS_URL: 'redis://x', ENCRYPTION_KEY: Buffer.alloc(32).toString('base64') }).TELEGRAM_API_URL).toBe('https://api.telegram.org');
  });
});

describe('access', () => {
  it('stores nothing until the owner allows the channel', async () => {
    await connect();
    await deliver(joined, post(1, BUY));
    expect(await messages()).toEqual([]);
    expect((await api('GET', '/api/sources/telegram')).body.chats).toMatchObject([{ id: String(VIP.id), title: VIP.title, status: 'NEW', canRead: true }]);
    await allow(VIP);
    await deliver(post(2, BUY));
    expect(await signals()).toMatchObject([{ source: 'TELEGRAM', channel: VIP.title, status: 'PENDING', instrument: 'XAUUSD' }]);
    await allow(VIP, false);
    await deliver(post(3, 'Close gold'));
    expect(await messages()).toHaveLength(1);
  });

  it('never reads strangers or groups', async () => {
    await ready();
    const group = { id: -77, type: 'supergroup', title: 'Chat room' };
    await deliver({ message: { message_id: 1, date: now(), chat: { id: 9, type: 'private', first_name: 'Stranger' }, text: BUY } }, { message: { message_id: 1, date: now(), chat: group, text: BUY } });
    expect(await messages()).toEqual([]);
    expect((await allow(group)).status).toBe(422);
  });

  it('reports lost access, and the test shows the real state', async () => {
    await ready();
    tg.state.members[String(VIP.id)] = 'administrator';
    expect((await api('POST', '/api/sources/telegram/test')).body.checks.map((c: { ok: boolean }) => c.ok)).toEqual([true, true]);
    delete tg.state.members[String(VIP.id)];
    expect((await api('POST', '/api/sources/telegram/test')).body.checks.map((c: { ok: boolean }) => c.ok)).toEqual([true, false]);
    await deliver({ my_chat_member: { chat: VIP, new_chat_member: { status: 'left' } } });
    expect(await logs('CHANNEL_ACCESS_LOST')).toEqual([`The bot can no longer read ${VIP.title}`]);
  });
});

describe('totals on the overview', () => {
  it('counts what the checks blocked, not tests or the trades the owner rejected', async () => {
    await ready();
    await deliver(post(1, 'Gold buy now 4320 TP 4330'), post(2, 'Maybe sell EURUSD now 1.0850 SL 1.0880 TP 1.0800'));
    await engine.ingest({ source: 'REPLAY', channelId: 'test', externalId: 't', text: 'Gold buy now 4320 TP 4330', occurredAt: new Date() });
    await engine.drain();
    const waiting = (await api('GET', '/api/approvals')).body.approvals;
    expect(waiting).toHaveLength(1);
    expect((await api('POST', `/api/approvals/${waiting[0].id}/reject`)).status).toBe(200);
    expect((await api('GET', '/api/overview')).body.signals).toEqual({ total: 2, blocked: 1 });
  });
});

describe('messages', () => {
  it('keeps id, time and reply, and applies updates', async () => {
    await ready();
    const at = now() - 60;
    await deliver(post(10, BUY, { date: at }), post(11, 'Sell EURUSD now 1.0850 SL 1.0880 TP 1.0800'), post(12, 'Cancel this', { reply_to_message: { message_id: 10, date: at, chat: VIP } }));
    const row = (await ctx.db.query("SELECT channel_id, external_id, occurred_at FROM source_events WHERE external_id = '10'")).rows[0];
    expect(row).toMatchObject({ channel_id: String(VIP.id), occurred_at: new Date(at * 1000) });
    expect(Object.fromEntries((await signals()).map((s) => [s.instrument, s.status]))).toEqual({ EURUSD: 'PENDING', XAUUSD: 'CANCELLED' });
  });

  it('applies an edit, and a repeat changes nothing', async () => {
    await ready();
    await deliver(post(10, BUY), edit(10, BUY), edit(10, BUY.replace('4315', '4316')));
    expect(await signals()).toMatchObject([{ stopLoss: 4316, version: 2, status: 'PENDING' }]);
    expect(await messages()).toHaveLength(2);
  });

  it('keeps a later stop change when only another part of the signal is edited', async () => {
    await ready();
    await deliver(post(10, BUY), post(11, 'Move SL to 4318'), edit(10, `${BUY} 🔥🔥`));
    expect(await signals()).toMatchObject([{ stopLoss: 4318, version: 2 }]);
    await deliver(edit(10, 'Gold buy now 4320 SL 4315 TP 4325 4335'));
    expect(await signals()).toMatchObject([{ stopLoss: 4318, takeProfit: [4325, 4335] }]);
  });

  it('does not repeat an instruction when its message is edited', async () => {
    await ready();
    await deliver(post(10, BUY), post(11, 'Close 50% of gold'), edit(11, 'Close 50% of gold ✅'));
    const [s] = await signals();
    expect((await signalHistory(ctx.db, s!.id)).map((h) => h.type)).toEqual(['NEW_TRADE', 'PARTIAL_CLOSE']);
    await deliver(edit(11, 'Close 70% of gold'));
    expect((await signalHistory(ctx.db, s!.id))).toHaveLength(2);
    expect((await api('GET', '/api/approvals')).body.approvals.some((a: { kind: string }) => a.kind === 'UPDATE')).toBe(true);
  });

  it('does not bring back a cancelled trade through an edit', async () => {
    await ready();
    await deliver(post(10, BUY), post(11, 'Cancel gold'), edit(10, BUY.replace('4315', '4316')));
    expect((await signals()).map((s) => s.status).sort()).toEqual(['CANCELLED', 'NEEDS_APPROVAL']);
  });

  it('asks when a signal is crossed out, although the words are the same', async () => {
    await ready();
    await deliver(post(10, BUY), edit(10, BUY, { entities: [{ type: 'strikethrough', offset: 0, length: BUY.length }] }));
    expect(await signals()).toMatchObject([{ status: 'NEEDS_APPROVAL', reasons: [{ message: 'Part of the message is crossed out.' }] }]);
  });

  it('reads captions, and says so when a picture or voice message was not read', async () => {
    await ready();
    const photo = [{ file_id: 'small', file_unique_id: 's' }, { file_id: 'big', file_unique_id: 'b' }];
    const chart = { channel_post: { message_id: 10, date: now(), chat: VIP, photo, caption: BUY } };
    const voice = { channel_post: { message_id: 11, date: now(), chat: VIP, voice: { file_id: 'v', file_unique_id: 'v', mime_type: 'audio/ogg' } } };
    const sticker = { channel_post: { message_id: 12, date: now(), chat: VIP, sticker: {} } };
    await deliver(chart, voice, sticker);
    expect(await signals()).toMatchObject([{ status: 'PENDING', reasons: [{ level: 'NOTE', code: 'media_not_read' }] }]);
    expect((await messages()).map((m) => m.media)).toEqual(['voice message', 'photo']);
    expect(await logs('MEDIA_NOT_READ')).toHaveLength(1);
    expect(await logs('PICTURE_FAILED')).toHaveLength(1);
    expect((await ctx.db.query("SELECT kind, raw->'media'->>'fileId' f FROM source_events ORDER BY seq")).rows).toEqual([{ kind: 'IMAGE', f: 'big' }, { kind: 'VOICE', f: 'v' }]);
  });

  it('turns a chart into plans that wait for approval, and keeps the picture', { timeout: 60_000 }, async () => {
    await ready();
    const bytes = readFileSync(new URL('fixtures/btc-two-plans.jpg', import.meta.url));
    tg.state.files.chart = bytes;
    const picture = { photo: [{ file_id: 'chart', file_unique_id: 'c1' }] };
    const message = { message_id: 20, date: now(), chat: VIP, ...picture };
    await deliver({ channel_post: message });
    const found = await signals();
    expect(found).toHaveLength(2);
    for (const s of found) {
      expect(s).toMatchObject({ status: 'NEEDS_APPROVAL', instrument: 'BTCUSD', timeframe: 'M15', extractor: 'rules + chart reader' });
      expect(s.reasons.every((r) => r.code === 'ambiguous')).toBe(true); // The two sides of one plan are not a conflict.
    }
    expect(found.find((s) => s.direction === 'BUY')).toMatchObject({ entryType: 'STOP', entryMin: 60631.2, stopLoss: 60552.4, takeProfit: [61310.6] });
    const stored = await api('GET', '/api/approvals');
    expect(stored.body.approvals).toHaveLength(2);
    const res = await ctx.app.inject({ url: `/api/messages/${stored.body.approvals[0].pictureOf}/picture`, headers: { host: 'localhost:4000' } });
    expect(res.statusCode).toBe(401);
    expect((await ctx.db.query('SELECT bytes FROM media_assets')).rows[0].bytes.equals(bytes)).toBe(true);
    expect(JSON.stringify((await ctx.db.query('SELECT * FROM audit_logs')).rows)).not.toContain(TOKEN.split(':')[1]);

    // A new caption for the same chart changes nothing.
    await deliver({ edited_channel_post: { ...message, edit_date: now(), caption: 'Good luck everyone' } });
    expect((await signals()).map((s) => [s.version, s.status])).toEqual([[1, 'NEEDS_APPROVAL'], [1, 'NEEDS_APPROVAL']]);
  });

  it('trades the pictures the owner sends to the bot without asking, only when that is on and all is clear', { timeout: 60_000 }, async () => {
    await ready();
    const chart = (name: string) => { const id = name.replaceAll('-', ''); tg.state.files[id] = readFileSync(new URL(`fixtures/${name}.jpg`, import.meta.url)); return { photo: [{ file_id: id, file_unique_id: id }] }; };
    const own = async (id: number, name: string, more: object = {}) => { await ctx.db.query('SET session_replication_role = replica; TRUNCATE signal_events, approvals, signals CASCADE; SET session_replication_role = origin'); await deliver({ message: { message_id: id, date: now(), chat: ME, ...chart(name), ...more } }); return (await signals()).map((s) => [s.direction, s.status, s.retest]); };
    await deliver({ message: { message_id: 1, date: now(), chat: ME, text: 'hi' } });
    await allow(ME);
    await ctx.db.query(`UPDATE settings SET risk = risk || '{"ownPictures":false}'`);
    expect(await own(2, 'gold-dark')).toEqual([['SELL', 'NEEDS_APPROVAL', true]]);
    // The retest applies to these pictures, whatever is chosen for other plans.
    await ctx.db.query(`UPDATE settings SET risk = risk || '{"ownPictures":true,"telegramRetest":false}'`);
    expect(await own(3, 'gold-dark')).toEqual([['SELL', 'PENDING', true]]);
    expect((await signals())[0]).toMatchObject({ instrument: 'XAUUSD', entryType: 'LIMIT', entryMin: 4338.5, stopLoss: 4343.75, takeProfit: [4322.25] });
    expect((await own(4, 'btc-two-plans')).map((s) => s[1])).toEqual(['PENDING', 'PENDING']); // "Need Retest & cc" is what the rule does.
    expect((await own(5, 'gold-no-labels')).map((s) => s[1])).toEqual(['NEEDS_APPROVAL']);
    expect((await own(6, 'gold-dark', { caption: 'only after the news' })).map((s) => s[1])).toEqual(['NEEDS_APPROVAL']);
    expect((await own(7, 'gold-dark', { caption: 'gold sell now 4338.5 sl 4350 tp 4322.25' })).map((s) => s[1])).toEqual(['NEEDS_APPROVAL']);
    expect(await own(8, 'gold-no-trade')).toEqual([]);
    // A channel's picture still asks.
    await deliver({ channel_post: { message_id: 9, date: now(), chat: VIP, ...chart('gold-dark') } });
    expect((await signals()).map((s) => s.status)).toEqual(['NEEDS_APPROVAL']);
  });

  it('waits a moment for a picture that cannot be downloaded, then uses the caption', async () => {
    await ready();
    tg.state.push({ channel_post: { message_id: 21, date: now(), chat: VIP, caption: BUY, photo: [{ file_id: 'x', file_unique_id: 'x' }] } });
    await cycle();
    tg.state.fail = 500;
    await engine.drain();
    await engine.drain();
    expect(await signals()).toEqual([]);
    await engine.drain();
    expect(await signals()).toMatchObject([{ status: 'PENDING', reasons: [{ code: 'media_not_read' }] }]);
    expect(await logs('PICTURE_FAILED')).toEqual(['A picture could not be loaded. Telegram has a temporary problem.']);
  });

  it('expires signals that arrive after the PC was off', async () => {
    await ready();
    await deliver(post(10, BUY, { date: now() - 3600 }));
    expect(await signals()).toMatchObject([{ status: 'EXPIRED' }]);
  });

  it('reads text in rich messages', () => {
    const text = (t: unknown) => ({ type: 'paragraph', text: t });
    expect(richText([{ type: 'heading', text: 'GOLD', size: 1 }, text(['Buy ', { type: 'bold', text: 'now 4320' }]),
      { type: 'list', items: [{ label: '1', blocks: [text('SL 4315')] }] }, { type: 'table', cells: [[{ text: 'TP' }, { text: '4330' }]] },
      { type: 'photo', photo: [], caption: { text: 'chart' } }, text({ type: 'strikethrough', text: 'old' })]))
      .toEqual({ text: 'GOLD\nBuy now 4320\nSL 4315\nTP 4330\nchart\nold', struck: true });
    expect(contentOf({ message_id: 1, date: 1, chat: VIP, sticker: {} } as TelegramMessage)).toBeNull();
  });
});

describe('private inbox', () => {
  const forward = (id: number, text: string, messageId: number, ago = 0) => ({ message: { message_id: id, date: now(), chat: ME, text, forward_origin: { type: 'channel', date: now() - ago, chat: VIP, message_id: messageId } } });

  it('counts a forwarded post as the original, once', async () => {
    await connect();
    await deliver({ message: { message_id: 1, date: now(), chat: ME, text: '/start' } });
    await allow(ME);
    await deliver(forward(2, BUY, 10, 60), forward(3, BUY, 10, 60), { message: { message_id: 4, date: now(), chat: ME, text: '/help' } });
    expect(await signals()).toMatchObject([{ channel: `${VIP.title}, forwarded`, status: 'PENDING' }]);
    expect((await ctx.db.query('SELECT channel_id, external_id FROM source_events')).rows).toEqual([{ channel_id: String(VIP.id), external_id: '10' }]);
    await deliver(forward(5, BUY.replace('4315', '4316'), 10, 60)); // forwarded again after the presenter edited it
    expect(await signals()).toMatchObject([{ stopLoss: 4316, version: 2 }]);
  });

  it('uses the original time of a forward, and accepts pasted text', async () => {
    await connect();
    await deliver({ message: { message_id: 1, date: now(), chat: ME, text: '/start' } });
    await allow(ME);
    await deliver(forward(2, BUY, 10, 3600));
    expect((await signals())[0]!.status).toBe('EXPIRED');
    await deliver({ message: { message_id: 3, date: now(), chat: ME, text: 'Sell EURUSD now 1.0850 SL 1.0880 TP 1.0800' } });
    expect((await signals())[0]).toMatchObject({ channel: 'Private inbox', status: 'PENDING' });
  });

  it('ignores a forward from a channel that is read directly', async () => {
    await ready();
    await deliver({ message: { message_id: 1, date: now(), chat: ME, text: '/start' } });
    await allow(ME);
    await deliver(post(10, BUY), forward(2, 'Gold sell now 4320 SL 4326 TP 4310', 10));
    expect(await signals()).toHaveLength(1);
    expect(await logs('FORWARD_IGNORED')).toHaveLength(1);
  });
});

describe('reliability', () => {
  const offsets = () => tg.state.calls.filter((c) => c.method === 'getUpdates').map((c) => c.body.offset);

  it('confirms a message only after storing it, then lets go of the offset', async () => {
    await ready();
    await cycle();
    tg.state.calls = [];
    const u = tg.state.push(post(10, BUY));
    const real = engine.ingest.bind(engine);
    engine.ingest = async () => { throw Object.assign(new Error('gone'), { code: 'ECONNREFUSED' }); };
    await expect(cycle()).rejects.toThrow('gone');
    expect(tg.state.updates).toHaveLength(1);
    engine.ingest = real;
    await cycle(); await cycle(); await cycle();
    expect(offsets()).toEqual([undefined, undefined, u.update_id + 1, undefined]);
    expect(await messages()).toHaveLength(1);
    // Telegram can restart its numbering lower after a quiet week.
    tg.state.nextId = 5;
    await deliver(post(11, 'Close gold'));
    expect(await messages()).toHaveLength(2);
  });

  it('skips an update it cannot read and continues', async () => {
    await ready();
    await deliver({ channel_post: { message_id: 'x' } }, post(10, `${BUY}\0`));
    expect(await signals()).toHaveLength(1);
    expect(await logs('TELEGRAM_UPDATE_FAILED')).toHaveLength(1);
  });

  it('reports an outage once, waits as told, and recovers', async () => {
    await ready();
    tg.state.fail = 502;
    expect([await cycle(), await cycle()]).toEqual([1000, 2000]);
    expect((await api('GET', '/api/sources/telegram')).body.status).toBe('CONNECTED');
    await cycle(); await cycle();
    expect((await api('GET', '/api/sources/telegram')).body).toMatchObject({ status: 'DISCONNECTED', detail: 'Telegram has a temporary problem.' });
    expect(await logs('SOURCE_DISCONNECTED')).toHaveLength(1);
    tg.state.fail = 429;
    expect(await cycle()).toBe(7000);
    tg.state.fail = 0;
    await cycle();
    expect(await logs('SOURCE_CONNECTED')).toHaveLength(1);
  });

  it('pauses without losing messages', async () => {
    await ready();
    await api('PUT', '/api/sources/telegram/paused', { paused: true });
    await deliver(post(10, BUY));
    expect(await messages()).toHaveLength(0);
    expect((await listIntegrations(ctx.db)).find((c) => c.id === 'telegram')).toMatchObject({ state: 'PAUSED', detail: 'Paused by you' });
    await api('PUT', '/api/sources/telegram/paused', { paused: false });
    await api('PUT', '/api/controls/monitoring', { enabled: false });
    await deliver();
    expect(await messages()).toHaveLength(0);
    await api('PUT', '/api/controls/monitoring', { enabled: true });
    await deliver();
    expect(await signals()).toHaveLength(1);
  });

  it('does not claim to be connected when nothing is reading', async () => {
    await ready();
    await ctx.db.query("UPDATE integrations SET updated_at = now() - interval '2 minutes' WHERE id = 'TELEGRAM'");
    expect((await listIntegrations(ctx.db)).find((c) => c.id === 'telegram')).toMatchObject({ state: 'DOWN', detail: 'The background worker is not reading' });
  });

  it('runs by itself, reacts to a pause at once and stops cleanly', async () => {
    await ready();
    const live = new TelegramReader({ db: ctx.db, bus: ctx.bus, config: testConfig({ TELEGRAM_API_URL: tg.url }), engine, onStored: () => void engine.drain() });
    live.start();
    tg.state.push(post(10, BUY));
    await expect.poll(signals, { timeout: 3000 }).toHaveLength(1);
    await api('PUT', '/api/sources/telegram/paused', { paused: true });
    await expect.poll(async () => (await api('GET', '/api/sources/telegram')).body.status, { timeout: 2000 }).toBe('PAUSED');
    const t = Date.now();
    await live.stop();
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
