import type { ChartReading } from '@agent/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startFakeYouTube, KEY as YT_KEY, MASTER, PAT } from '../../../e2e/fake-youtube.mjs';
import { extractWithRules } from '../src/signals/rules.js';
import { SignalEngine } from '../src/signals/engine.js';
import { chartStates, isEntering, spokenToEnglish } from '../src/signals/speech.js';
import { listApprovals, listMessages, listSignals } from '../src/signals/store.js';
import { listIntegrations } from '../src/status.js';
import { LiveWatch } from '../src/youtube/live.js';
import { leadingStream } from '../src/youtube/store.js';
import { TextReader } from '../src/chart/ocr.js';
import { readChart } from '../src/chart/read.js';
import { chart } from './chart-fixture.js';
import { client, ownerClient, startApp, testConfig } from './helpers.js';

const read = (t: string) => { const [e] = extractWithRules(spokenToEnglish(t)); return [e!.event_type, e!.instrument, e!.direction, e!.entry?.min ?? null, e!.stop_loss, ...e!.take_profit]; };

describe('spoken Urdu, Hindi and English', () => {
  it.each([
    ['گولڈ کو چار ہزار تین سو بیس پر بائے کرو اسٹاپ لاس 4311 ٹارگٹ 4340', ['NEW_TRADE', 'XAUUSD', 'BUY', 4320, 4311, 4340]],
    ['गोल्ड अभी सेल करो 4320 पर, 4329 का स्टॉप लॉस, 4300 का टारगेट', ['NEW_TRADE', 'XAUUSD', 'SELL', 4320, 4329, 4300]],
    ['gold ko buy karo 4320 pe stop loss 4311 target 4340', ['NEW_TRADE', 'XAUUSD', 'BUY', 4320, 4311, 4340]],
    ['buy gold now stop loss 4311 target 4340', ['NEW_TRADE', 'XAUUSD', 'BUY', null, 4311, 4340]],
    ['۴۳۲۰ سیل گولڈ اسٹاپ لاس ۴۳۲۹', ['NEW_TRADE', 'XAUUSD', 'SELL', 4320, 4329]],
    ['गोल्ड ४३२० खरीदो स्टॉप लॉस ४३११', ['NEW_TRADE', 'XAUUSD', 'BUY', 4320, 4311]],
    ['बिटकॉइन एक लाख पांच हजार पर सेल स्टॉप लॉस 105350', ['NEW_TRADE', 'BTCUSD', 'SELL', 105000, 105350]],
    ['گولڈ بند کر دو', ['CLOSE_TRADE', 'XAUUSD', null, null, null]],
    ['आज मार्केट बहुत अच्छा है, 4320 के ऊपर देखेंगे', ['COMMENTARY', null, null, null, null]],
  ])('%s', (text, expected) => expect(read(text)).toEqual(expected));

  it.each(['gold 4320 buy mat karo', 'گولڈ بائے مت کرو', 'गोल्ड 4320 सेल नहीं करना', 'گولڈ ابھی مت خریدو'])('is no order when it says not to: %s', (text) => expect(read(text)[0]).toBe('COMMENTARY'));

  it('reads number words with their scale, and leaves small words alone', () => {
    expect(spokenToEnglish('چار ہزار تین سو گیارہ')).toBe('4311');
    expect(spokenToEnglish('चार हज़ार तीन सौ पचासी')).toBe('4385');
    expect(spokenToEnglish('43 سو 20')).toBe('4320');
    expect(spokenToEnglish('4320 پوائنٹ 5')).toBe('4320.5');
    expect(spokenToEnglish('بیچ دو')).toBe('sell');
  });
});

describe('an entry, and mere talk about one', () => {
  it.each(["I'm buying gold here", 'I am in this trade now', 'okay we are going long', 'I just sold bitcoin', 'gold buy now', 'the trade is active now', 'trade active ho gaya', 'ٹریڈ ایکٹو ہو گئی', 'entry le li hai', 'buy kar diya', 'main buy kar raha hoon', 'sell karo', 'میں نے انٹری لے لی', 'ہم سیل کر رہے ہیں', 'گولڈ بائے کر دیا', 'मैंने एंट्री ले ली है', 'हम बाय कर रहे हैं', 'सेल कर दो'])('enters: %s', (t) => expect(isEntering(spokenToEnglish(t))).toBe(true));
  it.each(['wait for active', 'trade is not active yet', 'active hone ke baad buy karenge', 'this is a possible buy zone', 'if it breaks 4320 we buy', "I'm not buying here", 'we could sell from here', 'yesterday I bought gold', 'should I buy now?', "we're in a range", 'yahan se buy karenge', 'buy kar sakte hain', 'agar 4320 toota to sell karo', 'یہاں سے بائے کر سکتے ہیں', 'ہم بائے کریں گے', 'ابھی سیل مت کرو', 'यहां से बाय करेंगे', 'यह सेल का बॉक्स है', 'here is the box for a long'])('only talks: %s', (t) => expect(isEntering(spokenToEnglish(t))).toBe(false));
});

it('reads from the chart whether a trade waits or runs', () => {
  const states = (t: string[]) => chartStates(t).map((s) => [s.state, s.side]);
  expect(states(['BTC USD 15 MIN', 'WAIT FOR ACTIVE', 'Trade Active', 'LONG ACTIVE', 'SHORT NOT ACTIVE', 'NO RETEST NO TRADE', 'Need Retest & cc', 'Activated'])).toEqual([
    ['WAIT', null], ['ACTIVE', null], ['ACTIVE', 'BUY'], ['WAIT', 'SELL'], ['WAIT', null], ['WAIT', null], ['ACTIVE', null]]);
});

let yt: Awaited<ReturnType<typeof startFakeYouTube>>, ctx: Awaited<ReturnType<typeof startApp>>, api: ReturnType<typeof client>, engine: SignalEngine, live: LiveWatch;
beforeAll(async () => { yt = await startFakeYouTube(); });
afterAll(() => yt.close());
beforeEach(async () => {
  Object.assign(yt.state, { live: null, master: null, listed: true, fail: null, calls: [] });
  const env = { YOUTUBE_API_URL: yt.url };
  ctx = await startApp({ env });
  ({ api } = await ownerClient(ctx.app));
  engine = new SignalEngine(ctx.db, ctx.bus);
  live = new LiveWatch(ctx.db, ctx.bus, testConfig(env));
  return async () => { await engine.close(); await ctx.close(); };
});
const logs = async (event: string) => (await ctx.db.query('SELECT message FROM audit_logs WHERE event = $1', [event])).rows.map((r) => r.message as string);
const add = (id: string, leads = false) => api('POST', '/api/sources/youtube/channels', { id, leads });
const setUp = async () => { await api('PUT', '/api/sources/youtube/key', { key: YT_KEY }); await add(PAT); };
const source = async () => (await api('GET', '/api/sources/youtube')).body;

describe('the channel', () => {
  it('checks the key, keeps it secret and finds the channel by name', async () => {
    expect((await api('PUT', '/api/sources/youtube/key', { key: 'x'.repeat(39) })).body.error).toBe('YouTube did not accept the key. Nothing was changed.');
    expect((await api('PUT', '/api/sources/youtube/key', { key: YT_KEY })).body).toMatchObject({ hasKey: true, channels: [] });
    expect((await api('POST', '/api/sources/youtube/search', { name: 'Trade with Pat' })).body.channels).toMatchObject([{ id: PAT, title: 'Trade with Pat' }]);
    expect((await api('POST', '/api/sources/youtube/search', { name: 'https://www.youtube.com/@tradewithpat' })).body.channels).toHaveLength(1);
    expect((await add(PAT)).body.channels).toMatchObject([{ title: 'Trade with Pat', live: null, auto: false, leads: false }]);
    expect((await add(PAT)).status).toBe(409);
    const all = JSON.stringify([(await api('GET', '/api/sources/youtube')).body, (await ctx.db.query('SELECT * FROM integrations')).rows, (await ctx.db.query('SELECT * FROM audit_logs')).rows, yt.state.calls]);
    expect(all).not.toContain(YT_KEY);
    expect((await api('POST', '/api/sources/youtube/disconnect')).body).toMatchObject({ hasKey: false, channels: [] });
  });

  it('says once when it goes live and when it ends', async () => {
    await setUp();
    await live.cycle();
    expect(await source()).toMatchObject({ status: 'CONNECTED', channels: [{ live: null }] });
    yt.state.live = { id: 'abcdefghijk', title: 'Gold live' };
    await live.cycle(); await live.cycle();
    expect((await source()).channels[0].live).toMatchObject({ videoId: 'abcdefghijk', title: 'Gold live' });
    expect(await logs('YOUTUBE_LIVE')).toEqual(['Trade with Pat is live: Gold live']);
    expect((await listIntegrations(ctx.db)).find((c) => c.id === 'youtube')).toMatchObject({ state: 'UP', detail: 'Live: Trade with Pat' });
    // A failure is not the end of the stream.
    yt.state.fail = 'quotaExceeded';
    await live.cycle();
    expect(await source()).toMatchObject({ status: 'DISCONNECTED', channels: [{ live: { videoId: 'abcdefghijk' } }] });
    yt.state.fail = null; yt.state.live = null;
    await live.cycle();
    expect(await logs('YOUTUBE_ENDED')).toHaveLength(1);
  });

  it('finds a stream that is missing in the list of videos', async () => {
    await setUp();
    Object.assign(yt.state, { live: { id: 'abcdefghijk', title: 'Hidden' }, listed: false });
    await live.cycle();
    expect(await logs('YOUTUBE_LIVE')).toEqual(['Trade with Pat is live: Hidden']);
  });
});

describe('a stream that leads', () => {
  const telegram = async (n: number) => { await engine.ingest({ source: 'TELEGRAM', channelId: 'c', externalId: String(n), text: `Gold buy now ${4320 + n * 20} SL ${4311 + n * 20} TP ${4340 + n * 20}`, occurredAt: new Date() }); await engine.drain(); return (await listSignals(ctx.db, { limit: 10 }))[0]!; };

  it('keeps new Telegram trades out only while the master is live', async () => {
    await setUp(); await add(MASTER, true);
    yt.state.live = { id: 'patpatpat01', title: 'Pat' };
    await live.cycle();
    // Pat does not replace Telegram.
    expect(await leadingStream(ctx.db)).toBeNull();
    expect((await telegram(1)).status).not.toBe('REJECTED');
    yt.state.master = { id: 'mastermast1', title: 'Master' };
    await live.cycle();
    expect((await source()).channels.map((c: { live: { videoId: string } | null }) => c.live?.videoId)).toEqual(['patpatpat01', 'mastermast1']);
    const kept = await telegram(2);
    expect(kept).toMatchObject({ status: 'REJECTED', source: 'TELEGRAM' });
    expect(kept.reasons.map((r) => r.message)).toContain('Bullish Bull Master is live, so the stream decides and not Telegram.');
    // An answer that is too old counts for nothing, so Telegram cannot stay switched off by a fault.
    await ctx.db.query("UPDATE integrations SET config = config || jsonb_build_object('checkedAt', now() - interval '20 minutes') WHERE id = 'YOUTUBE'");
    expect(await leadingStream(ctx.db)).toBeNull();
    await live.cycle();
    yt.state.master = null;
    await live.cycle();
    expect((await telegram(3)).status).not.toBe('REJECTED');
    expect(await logs('YOUTUBE_ENDED')).toEqual(['The stream of Bullish Bull Master has ended. Telegram trades continue']);
  });
});

describe('reading a stream', { timeout: 60_000 }, () => {
  const hear = async (text: string, drawn = 'NO', channelId: string | null = PAT) => (await api('POST', '/api/stream/speech', { channelId, text, drawn })).body;
  beforeEach(setUp);

  it('turns speech into a question, never into a trade by itself', async () => {
    expect(await hear('السلام علیکم دوستو آج مارکیٹ اچھی ہے')).toMatchObject({ state: 'NOTHING' });
    expect((await listMessages(ctx.db, 10))).toEqual([]);
    const said = 'گولڈ 4320 پر بائے کرو اسٹاپ لاس 4311 ٹارگٹ 4340';
    expect(await hear(said)).toMatchObject({ state: 'SIGNAL' });
    expect(await hear(said)).toMatchObject({ state: 'KNOWN' });
    await engine.drain();
    const [s, ...more] = await listSignals(ctx.db, { limit: 10 });
    expect(more).toEqual([]);
    expect(s).toMatchObject({ source: 'YOUTUBE', status: 'NEEDS_APPROVAL', instrument: 'XAUUSD', direction: 'BUY', entryMin: 4320, text: said });
    expect(JSON.stringify(s!.reasons)).toContain('Speech is easily misheard');
    expect(await listApprovals(ctx.db)).toHaveLength(1);
  });

  it('joins an instruction said in two parts, and uses the chosen market', async () => {
    expect(await hear('4320 par buy')).toMatchObject({ state: 'NOTHING' });
    expect(await hear('stop loss 4311 target 4340')).toMatchObject({ state: 'SIGNAL' });
    await engine.drain();
    const [s] = await listSignals(ctx.db, { limit: 10 });
    expect(s).toMatchObject({ status: 'NEEDS_APPROVAL', instrument: 'XAUUSD', direction: 'BUY', entryMin: 4320, takeProfit: [4340] });
    expect(JSON.stringify(s!.reasons)).toContain('No market was named, so XAUUSD is used');
  });

  it('asks before a spoken change to a trade', async () => {
    await engine.ingest({ source: 'TELEGRAM', channelId: 'c', externalId: '1', text: 'Gold buy now 4320 SL 4311 TP 4340', occurredAt: new Date() });
    await engine.drain();
    const before = (await listSignals(ctx.db, { limit: 10 }))[0]!;
    await hear('گولڈ بند کر دو');
    await engine.drain();
    expect((await listSignals(ctx.db, { limit: 10 }))[0]!.status).toBe(before.status);
    expect((await listApprovals(ctx.db)).some((a) => a.kind === 'UPDATE')).toBe(true);
  });

  // The browser reads the picture in real use. Here the server's reader does it, with the same steps.
  const readings = new Map<string, Promise<ChartReading>>(), reader = new TextReader();
  afterAll(() => reader.close());
  const reading = (name: string) => readings.get(name) ?? readings.set(name, readChart(chart(name), reader)).get(name)!;
  const show = async (name: string, text?: string[]) => { const { plans, price, text: own } = await reading(name); return (await api('POST', '/api/stream/chart', { channelId: PAT, plans, price, text: text ?? own, picture: chart(name).toString('base64') })).body; };
  const written = async (...text: string[]) => (await api('POST', '/api/stream/text', { channelId: PAT, text })).body;
  const first = async () => { await engine.drain(); return (await listSignals(ctx.db, { limit: 10 }))[0]; };
  const GOLD = 'XAUUSD 5 MIN';

  it('takes no trade from a box until the speaker enters, then uses its prices', async () => {
    expect(await show('btc-two-plans')).toMatchObject({ state: 'DRAWN' });
    expect(await hear('yahan se buy kar sakte hain, ya sell', 'READ')).toMatchObject({ state: 'NOTHING' });
    await engine.drain();
    expect(await listMessages(ctx.db, 10)).toEqual([]);
    // Two boxes, and no word about which one.
    expect(await hear('entry le li hai', 'READ')).toMatchObject({ state: 'WAITING' });
    expect(await hear('میں نے سیل کر دیا', 'READ')).toMatchObject({ state: 'SIGNAL' });
    expect(await hear('sell kar diya', 'READ')).toMatchObject({ state: 'KNOWN' });
    await engine.drain();
    const all = await listSignals(ctx.db, { limit: 10 });
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ instrument: 'BTCUSD', direction: 'SELL', entryType: 'MARKET', status: 'NEEDS_APPROVAL', source: 'YOUTUBE' });
    expect(all[0]!.stopLoss).toBeGreaterThan(all[0]!.entryMin!);
    expect(all[0]!.pictureOf).toBeTruthy();
    // The chart itself still says "wait for retest".
    expect(JSON.stringify(all[0]!.reasons)).toContain('The chart still says');
  });

  it('waits for a box that is still being read', async () => {
    expect(await hear("I'm buying now", 'NEW')).toMatchObject({ state: 'WAITING' });
    expect(await show('btc-two-plans')).toMatchObject({ state: 'SIGNAL' });
    expect(await first()).toMatchObject({ instrument: 'BTCUSD', direction: 'BUY' });
  });

  it('enters when "wait for active" on the chart becomes "trade active", once', async () => {
    expect(await show('gold-dark', [GOLD, 'WAIT FOR ACTIVE'])).toMatchObject({ state: 'DRAWN' });
    expect(await written(GOLD, 'WAIT FOR ACTIVE')).toMatchObject({ state: 'DRAWN' });
    expect(await first()).toBeUndefined();
    expect(await written(GOLD, 'TRADE ACTIVE')).toMatchObject({ state: 'SIGNAL' });
    expect(await written(GOLD, 'TRADE ACTIVE')).toMatchObject({ state: 'KNOWN' });
    expect(await hear('trade active hai', 'READ')).toMatchObject({ state: 'KNOWN' });
    const s = await first();
    expect(s).toMatchObject({ instrument: 'XAUUSD', entryType: 'MARKET', status: 'NEEDS_APPROVAL', text: 'TRADE ACTIVE' });
    expect(s!.reasons.map((r) => r.message)).toContain('Written on the chart in a live stream: "TRADE ACTIVE".');
    expect(JSON.stringify(s!.reasons)).not.toContain('not understood');
    expect(await listSignals(ctx.db, { limit: 10 })).toHaveLength(1);
  });

  it('asks which box is meant when two are drawn', async () => {
    await show('btc-two-plans', ['BTC USD', 'WAIT FOR ACTIVE']);
    expect(await written('BTC USD', 'TRADE ACTIVE')).toMatchObject({ state: 'WAITING' });
    expect(await first()).toBeUndefined();
    expect(await written('BTC USD', 'SHORT ACTIVE', 'LONG WAIT FOR ACTIVE')).toMatchObject({ state: 'SIGNAL' });
    expect(await first()).toMatchObject({ direction: 'SELL' });
  });

  it('starts without asking only when that is switched on and nothing is left to guess', async () => {
    expect((await api('PUT', `/api/sources/youtube/channels/${PAT}`, { auto: true })).body.channels[0]).toMatchObject({ auto: true });
    const { plans } = await reading('gold-dark'), side = plans[0]!.direction;
    await show('gold-dark', [GOLD, 'WAIT FOR ACTIVE']);
    // The other direction than the box: its prices are not used, and nothing is traded without a stop.
    await hear(`I am ${side === 'BUY' ? 'selling' : 'buying'} now`, 'READ');
    expect(await first()).toMatchObject({ status: 'REJECTED', stopLoss: null });
    await ctx.db.query("UPDATE signals SET signalled_at = signalled_at - interval '2 hours'");
    await written(GOLD, 'TRADE ACTIVE');
    const s = await first();
    expect(s!.reasons.filter((r) => r.level === 'CONFIRM')).toEqual([]);
    expect(s).toMatchObject({ status: 'PENDING', direction: side, entryType: 'MARKET' });
  });

  it('asks when a trade was active before the agent saw it, although it may trade alone', async () => {
    await api('PUT', `/api/sources/youtube/channels/${PAT}`, { auto: true });
    expect(await show('gold-dark', [GOLD, 'TRADE ACTIVE'])).toMatchObject({ state: 'SIGNAL' });
    const s = await first();
    expect(s!.status).toBe('NEEDS_APPROVAL');
    expect(JSON.stringify(s!.reasons)).toContain('already active when the agent first saw it');
  });

  it('needs a signed-in trader, a real picture, prices that fit and monitoring', async () => {
    expect((await client(ctx.app)('POST', '/api/stream/speech', { channelId: null, text: 'x' })).status).toBe(401);
    const good = { channelId: PAT, text: [], price: null, picture: chart('gold-dark').toString('base64'), plans: [{ direction: 'BUY', entry: 10, stop: 9, target: 12, measured: [], lines: [] }] };
    expect((await api('POST', '/api/stream/chart', { ...good, picture: Buffer.from('no picture').toString('base64') })).status).toBe(422);
    expect((await api('POST', '/api/stream/chart', { ...good, plans: [{ ...good.plans[0], stop: 11 }] })).status).toBe(400);
    expect((await api('POST', '/api/stream/speech', { channelId: MASTER, text: 'buy gold' })).status).toBe(404);
    await api('PUT', '/api/controls/monitoring', { enabled: false });
    expect((await api('POST', '/api/stream/speech', { channelId: PAT, text: 'buy gold' })).status).toBe(409);
  });
});
