import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import type { ExtractedEvent } from '@agent/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TextReader } from '../src/chart/ocr.js';
import type { AiOptions } from '../src/signals/ai.js';
import { extract, extractPicture } from '../src/signals/extract.js';
import { ownerClient, startApp } from './helpers.js';

/** Stands in for the AI service. It checks our side of the exchange, not how well a real model reads. */
let server: Server;
let ai: AiOptions;
let requests: { headers: Record<string, unknown>; body: Record<string, any> }[] = [];
let reply: { status?: number; stop?: string; events?: unknown } = {};

const event = (e: Partial<ExtractedEvent>): ExtractedEvent => ({
  event_type: 'NEW_TRADE', instrument: 'gold', direction: 'BUY', entry: { type: 'MARKET', min: null, max: null }, stop_loss: null, stop_to_breakeven: false,
  take_profit: [], target_reached: null, close_percent: null, timeframe: null, extraction_confidence: 0.95, ambiguities: [], ...e,
});

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      requests.push({ headers: req.headers, body: JSON.parse(raw) });
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.status
        ? { type: 'error', error: { type: 'x', message: 'x' } }
        : { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: reply.stop ?? 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
          content: [{ type: 'text', text: JSON.stringify({ events: reply.events }) }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  ai = { apiKey: 'sk-test-key-000000000000', model: 'claude-opus-5-6', baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
});
afterAll(() => server.close());
beforeEach(() => { requests = []; reply = {}; });

const HINDI = 'गोल्ड में खरीदारी करें 4320, stop 4315 target 4330';

describe('AI reader', () => {
  it('is not asked when the rules are sure or nothing is about trading', async () => {
    await extract('Gold buy now 4320 SL 4315 TP 4330', ai);
    await extract('Good morning everyone!', ai);
    expect(requests).toHaveLength(0);
  });

  it('reads what the rules cannot', async () => {
    reply.events = [event({ entry: { type: 'MARKET', min: 4320, max: 4320 }, stop_loss: 4315, take_profit: [4330] })];
    const r = await extract(HINDI, ai);
    expect(r).toMatchObject({ extractor: 'rules + claude-opus-5-6', events: [{ instrument: 'XAUUSD', direction: 'BUY', stop_loss: 4315, ambiguities: [] }] });
    expect(requests[0]!.headers.authorization).toBe(`Bearer ${ai.apiKey}`);
    expect(requests[0]!.body).toMatchObject({ model: 'claude-opus-5-6', output_config: { effort: 'medium', format: { type: 'json_schema' } }, fallbacks: 'default' });
    expect(requests[0]!.body.messages[0].content[0].text).toContain(HINDI);
  });

  it('refuses prices that are not in the message', async () => {
    reply.events = [event({ stop_loss: 4310, take_profit: [4330] })];
    const r = await extract(HINDI, ai);
    expect(r.aiError).toMatch(/not in the message \(4310\)/);
    expect(r.extractor).toBe('rules');
  });

  it('cannot remove a doubt the rules raised, and disagreement adds one', async () => {
    const text = 'Maybe buy gold 4320 SL 4315 TP 4330';
    reply.events = [event({ entry: { type: 'MARKET', min: 4320, max: 4320 }, stop_loss: 4315, take_profit: [4330] })];
    expect((await extract(text, ai)).events[0]!.ambiguities).toEqual(['The wording is conditional or uncertain.']);
    reply.events = [event({ direction: 'SELL', stop_loss: 4315, take_profit: [4330] })];
    const r = await extract(text, ai);
    expect(r.events[0]).toMatchObject({ direction: 'BUY' });
    expect(r.events[0]!.ambiguities).toContain('The rules and the AI disagree about the direction: BUY or SELL.');
    reply.events = [event({ event_type: 'COMMENTARY', instrument: null, direction: null, entry: null })];
    expect((await extract(text, ai)).events[0]).toMatchObject({ event_type: 'NEW_TRADE', ambiguities: expect.arrayContaining(['The AI read this message differently: commentary.']) });
  });

  it.each([
    [{ status: 401 }, /key was not accepted/], [{ status: 404 }, /not available/], [{ stop: 'refusal', events: [event({})] }, /no usable answer/],
    [{ stop: 'schema_enforcement_failed', events: [event({})] }, /no usable answer/], [{ events: [{ event_type: 'BUY!' }] }, /required form/],
  ])('falls back to the rules on %j', async (r, message) => {
    reply = r;
    const x = await extract(HINDI, ai);
    expect(x.extractor).toBe('rules');
    expect(x.aiError).toMatch(message);
  });
});

describe('AI settings', () => {
  it('checks the key before saving, stores it encrypted and never returns it', async () => {
    const ctx = await startApp({ aiBaseUrl: ai.baseURL });
    try {
      const { api } = await ownerClient(ctx.app);
      const on = { enabled: true, model: 'claude-opus-5-6', apiKey: ai.apiKey };
      reply = { status: 401 };
      expect(await api('PUT', '/api/settings/ai', on)).toMatchObject({ status: 422, body: { error: 'The API key was not accepted. Nothing was changed.' } });
      expect((await api('GET', '/api/settings/ai')).body).toEqual({ enabled: false, model: 'claude-opus-5-6', hasKey: false });
      reply = { events: [event({ event_type: 'COMMENTARY', instrument: null, direction: null, entry: null })] };
      expect((await api('PUT', '/api/settings/ai', on)).body).toEqual({ enabled: true, model: 'claude-opus-5-6', hasKey: true });
      expect((await api('PUT', '/api/settings/ai', { enabled: false, model: 'claude-haiku-5-5' })).body).toEqual({ enabled: false, model: 'claude-haiku-5-5', hasKey: true });
      const dump = JSON.stringify((await ctx.db.query('SELECT * FROM integrations')).rows) + JSON.stringify((await ctx.db.query('SELECT * FROM audit_logs')).rows);
      expect(dump).not.toContain(ai.apiKey);
      expect((await api('PUT', '/api/settings/ai', { enabled: true, model: 'claude-haiku-5-5', apiKey: null })).status).toBe(422);
    } finally { await ctx.close(); }
  });
});

describe('signal API', () => {
  it('takes a pasted message, lists it and protects every route', async () => {
    const ctx = await startApp();
    try {
      const { api } = await ownerClient(ctx.app);
      const { client } = await import('./helpers.js');
      const anon = client(ctx.app);
      for (const u of ['/api/signals', '/api/messages', '/api/approvals', '/api/settings/ai']) expect((await anon('GET', u)).status, u).toBe(401);
      expect((await anon('POST', '/api/messages/test', { text: 'x' })).status).toBe(401);
      expect((await api('POST', '/api/messages/test', { text: 'Maybe buy gold 4320 SL 4315 TP 4330' })).status).toBe(200);
      const { SignalEngine } = await import('../src/signals/engine.js');
      await new SignalEngine(ctx.db, ctx.bus).drain();
      expect((await api('GET', '/api/signals?instrument=xauusd&status=NEEDS_APPROVAL')).body.signals).toHaveLength(1);
      expect((await api('GET', '/api/signals?direction=SELL')).body.signals).toHaveLength(0);
      expect((await api('GET', '/api/signals?status=nope')).status).toBe(400);
      expect((await api('GET', '/api/overview')).body.openApprovals).toBe(1);
      const [a] = (await api('GET', '/api/approvals')).body.approvals;
      expect((await api('POST', `/api/approvals/${a.id}/approve`, { version: a.signal.version })).status).toBe(200);
      expect((await api('POST', `/api/approvals/${a.id}/reject`)).status).toBe(409);
      expect((await api('GET', `/api/signals/${a.signal.id}/history`)).body.events).toHaveLength(2);
    } finally { await ctx.close(); }
  });
});

describe('AI and chart pictures', { timeout: 60_000 }, () => {
  const reader = new TextReader();
  afterAll(() => reader.close());
  const read = (name: string, caption = '') => extractPicture({ bytes: readFileSync(new URL(`fixtures/${name}.jpg`, import.meta.url)), type: 'image/jpeg' }, caption, reader, ai);

  it('is not asked when every price was found on a label', async () => {
    expect((await read('gold-dark')).events).toMatchObject([{ direction: 'SELL', stop_loss: 4343.75 }]);
    expect(requests).toHaveLength(0);
  });

  it('checks measured prices, and never replaces them', async () => {
    reply.events = [event({ entry: { type: 'MARKET', min: 4328.5, max: 4328.5 }, stop_loss: 4313.5, take_profit: [4343.5] })];
    const r = await read('gold-no-labels');
    expect(requests[0]!.body.messages[0].content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg' } });
    expect(r.extractor).toBe('rules + chart reader + claude-opus-5-6');
    expect(r.events[0]!.stop_loss).toBeCloseTo(4323.5, 0);
    expect(r.events[0]!.ambiguities.join()).toMatch(/The AI read a different stop loss: 4313.5 instead of/);
  });

  it('says when only the AI could read a chart', async () => {
    reply.events = [event({ entry: { type: 'MARKET', min: 4328, max: 4328 }, stop_loss: 4323, take_profit: [4343] })];
    const r = await read('gold-no-trade');
    expect(r.events[0]).toMatchObject({ instrument: 'XAUUSD', stop_loss: 4323 });
    expect(r.events[0]!.ambiguities.join()).toContain('Only the AI could read this chart');
    reply = { status: 500 };
    expect(await read('gold-no-trade')).toMatchObject({ events: [{ event_type: 'COMMENTARY' }], aiError: expect.stringContaining('AI service') });
  });
});

describe('testing with a picture', () => {
  it('stores it, serves it to signed-in users and refuses other files', async () => {
    const ctx = await startApp();
    try {
      const { api, cookie } = await ownerClient(ctx.app);
      const bytes = readFileSync(new URL('fixtures/gold-dark.jpg', import.meta.url));
      const sent = await api('POST', '/api/messages/test-picture?text=chart', bytes, { 'content-type': 'image/jpeg' });
      expect(sent.status).toBe(200);
      expect((await api('GET', '/api/messages')).body.messages).toMatchObject([{ id: sent.body.id, text: 'chart', media: 'photo', picture: true, chart: null }]);
      const got = await ctx.app.inject({ url: `/api/messages/${sent.body.id}/picture`, headers: { host: 'localhost:4000', cookie } });
      expect([got.headers['content-type'], got.rawPayload.equals(bytes)]).toEqual(['image/jpeg', true]);
      expect((await api('POST', '/api/messages/test-picture', Buffer.from('<svg/>'), { 'content-type': 'image/png' })).status).toBe(422);
      expect((await api('POST', '/api/messages/test-picture', Buffer.alloc(11 * 1024 * 1024), { 'content-type': 'image/png' })).status).toBe(413);
    } finally { await ctx.close(); }
  });
});
