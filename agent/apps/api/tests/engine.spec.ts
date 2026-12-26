import type { Source } from '@agent/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SignalEngine } from '../src/signals/engine.js';
import { listApprovals, listSignals, signalHistory } from '../src/signals/store.js';
import { looseStops, startApp } from './helpers.js';

let ctx: Awaited<ReturnType<typeof startApp>>;
let engine: SignalEngine;
let userId: string;
let n = 0;

beforeAll(async () => { ctx = await startApp(); await looseStops(ctx.db); });
afterAll(() => ctx.close());
beforeEach(async () => {
  // A fresh schema per test would be slow; permanent tables cannot be emptied, so triggers are bypassed here only.
  await ctx.db.query(`SET session_replication_role = replica; DELETE FROM signal_events; DELETE FROM approvals; DELETE FROM signals; DELETE FROM extractions; DELETE FROM source_events; DELETE FROM audit_logs; SET session_replication_role = origin`);
  engine = new SignalEngine(ctx.db, ctx.bus);
  userId = (await ctx.db.query("INSERT INTO users (username, password_hash, role) VALUES ($1,'x','OWNER') RETURNING id", [`u${++n}`])).rows[0].id;
});

interface Opts { source?: Source; channel?: string; id?: string; ago?: number; replyTo?: string }
const send = async (text: string, o: Opts = {}) => {
  await engine.ingest({ source: o.source ?? 'TELEGRAM', channelId: o.channel ?? 'vip', externalId: o.id ?? String(++n), text, occurredAt: new Date(Date.now() - (o.ago ?? 0) * 60_000), replyTo: o.replyTo });
  await engine.drain();
};
const signals = () => listSignals(ctx.db, { limit: 50 });
const latest = async () => (await signals())[0]!;
const approvals = () => listApprovals(ctx.db);
const codes = async () => (await latest()).reasons.map((r) => r.code);
const logged = async (event: string) => (await ctx.db.query('SELECT 1 FROM audit_logs WHERE event = $1', [event])).rowCount;

const BUY = 'Gold buy now 4320 SL 4315 TP 4325 4330';
const SELL = 'Sell EURUSD now 1.0850 SL 1.0880 TP 1.0800';

describe('new signals', () => {
  it('accepts clear buy and sell signals', async () => {
    await send(BUY);
    expect(await latest()).toMatchObject({ status: 'PENDING', instrument: 'XAUUSD', direction: 'BUY', entryMin: 4320, stopLoss: 4315, takeProfit: [4325, 4330], reasons: [], source: 'TELEGRAM' });
    await send(SELL);
    expect(await latest()).toMatchObject({ status: 'PENDING', instrument: 'EURUSD', direction: 'SELL' });
    expect(await approvals()).toEqual([]);
  });

  it.each([
    ['missing stop', 'Gold buy now 4320 TP 4330', 'REJECTED', 'stop_missing'],
    ['missing target', 'Gold buy now 4320 SL 4315', 'NEEDS_APPROVAL', 'target_missing'],
    ['unclear instrument', 'Buy now 4320 SL 4315 TP 4330', 'NEEDS_APPROVAL', 'instrument_missing'],
    ['stop on the wrong side', 'Gold buy now 4320 SL 4326 TP 4330', 'NEEDS_APPROVAL', 'stop_wrong_side'],
    ['target on the wrong side', 'Gold sell now 4320 SL 4326 TP 4330', 'NEEDS_APPROVAL', 'target_wrong_side'],
    ['shortened prices', 'Gold buy 4320 SL 15 TP 30', 'NEEDS_APPROVAL', 'price_implausible'],
    ['uncertain wording', 'Maybe buy gold 4320 SL 4315 TP 4330', 'NEEDS_APPROVAL', 'ambiguous'],
    ['stop in pips', 'Gold buy now 4320 SL 50 pips TP 4330', 'NEEDS_APPROVAL', 'stop_missing'],
  ])('%s', async (_name, text, status, code) => {
    await send(text);
    expect((await latest()).status).toBe(status);
    expect(await codes()).toContain(code);
    expect(await approvals()).toHaveLength(status === 'NEEDS_APPROVAL' ? 1 : 0);
  });

  it('creates nothing from commentary', async () => {
    await send('Gold is looking bullish today');
    expect(await signals()).toEqual([]);
  });

  it('expires old signals on arrival and later', async () => {
    await send(BUY, { ago: 60 });
    expect((await latest()).status).toBe('EXPIRED');
    await send('Gold sell limit 4350 SL 4358 TP 4330', { ago: 60 });
    expect((await signals()).find((s) => s.entryType === 'LIMIT')!.status).toBe('PENDING');
    await send('Buy silver now 48 SL 47 TP 50, maybe');
    await ctx.db.query("UPDATE signals SET expires_at = now() WHERE status = 'NEEDS_APPROVAL'");
    await engine.drain();
    expect((await latest()).status).toBe('EXPIRED');
    expect(await approvals()).toEqual([]);
  });

  it('rejects instruments on the blocked list', async () => {
    await ctx.db.query(`UPDATE settings SET risk = risk || '{"blockedInstruments":["XAUUSD"]}'`);
    await send(BUY);
    await ctx.db.query(`UPDATE settings SET risk = risk || '{"blockedInstruments":[]}'`);
    expect(await codes()).toEqual(['instrument_blocked']);
  });
});

describe('duplicates and conflicts', () => {
  it('ignores the same delivery and rejects the same trade sent again', async () => {
    await send(BUY, { id: '1' });
    await send(BUY, { id: '1' });
    expect(await signals()).toHaveLength(1);
    await send('XAUUSD BUY 4320\nSL 4315\nTP 4330 4325', { source: 'WHATSAPP' });
    expect(await latest()).toMatchObject({ status: 'REJECTED', source: 'WHATSAPP' });
    expect(await codes()).toEqual(['duplicate']);
  });

  it('asks when two sources give different prices', async () => {
    await send(BUY);
    await send('Gold buy now 4320 SL 4312 TP 4325 4330', { source: 'YOUTUBE' });
    expect(await codes()).toEqual(['conflict_levels']);
    expect((await latest()).status).toBe('NEEDS_APPROVAL');
  });

  it('puts both signals on hold when directions are opposite', async () => {
    await send(BUY);
    await send('Gold sell now 4320 SL 4326 TP 4310', { source: 'YOUTUBE' });
    expect((await signals()).map((s) => [s.status, s.reasons.map((r) => r.code)])).toEqual([['NEEDS_APPROVAL', ['conflict_direction']], ['NEEDS_APPROVAL', ['conflict_direction']]]);
    expect(await approvals()).toHaveLength(2);
  });

  it('keeps pasted tests apart from real signals', async () => {
    await send(BUY);
    await send('Gold sell now 4320 SL 4326 TP 4310', { source: 'REPLAY' });
    await send('Close gold', { source: 'REPLAY' });
    expect((await signals()).map((s) => [s.source, s.status])).toEqual([['REPLAY', 'CLOSED'], ['TELEGRAM', 'PENDING']]);
  });
});

describe('updates', () => {
  it('changes the one matching signal and keeps its history', async () => {
    await send(BUY);
    await send(SELL);
    await send('Gold move SL to 4317');
    const [eur, gold] = await signals();
    expect(gold).toMatchObject({ instrument: 'XAUUSD', stopLoss: 4317, status: 'PENDING' });
    expect(eur).toMatchObject({ stopLoss: 1.088 });
    const history = await signalHistory(ctx.db, gold!.id);
    expect(history.map((h) => h.type)).toEqual(['NEW_TRADE', 'SL_UPDATE']);
    expect(history[1]!.payload).toMatchObject({ from: { levels: { stopLoss: 4315 } }, to: { levels: { stopLoss: 4317 } } });
  });

  it('cancels and closes', async () => {
    await send(BUY);
    await send('Cancel previous setup.');
    expect((await latest()).status).toBe('CANCELLED');
    await send(BUY, { source: 'WHATSAPP' }); // a late copy must not revive it by itself
    expect((await latest()).status).toBe('NEEDS_APPROVAL');
    expect(await codes()).toEqual(['already_ended']);
    await send('Close Gold buy.', { source: 'WHATSAPP' });
    expect((await latest()).status).toBe('CLOSED');
  });

  it('asks which signal is meant when several match, and changes only that one', async () => {
    await send(BUY);
    await send(SELL);
    await send('Move stop loss to 4318');
    const [a] = await approvals();
    expect(a).toMatchObject({ kind: 'UPDATE', reasons: [{ code: 'several_matches' }] });
    expect(a!.candidates).toHaveLength(2);
    const gold = a!.candidates.find((s) => s.instrument === 'XAUUSD')!;
    await expect(engine.approve(a!.id, userId, {})).rejects.toThrow(/Choose which/);
    await engine.approve(a!.id, userId, { signalId: gold.id });
    expect((await signals()).map((s) => s.stopLoss)).toEqual([1.088, 4318]);
    expect(await approvals()).toEqual([]);
  });

  it('uses the reply to find the signal', async () => {
    await send(BUY, { id: '10' });
    await send(SELL, { id: '11' });
    await send('Cancel this', { replyTo: '10' });
    expect((await signals()).map((s) => [s.instrument, s.status])).toEqual([['EURUSD', 'PENDING'], ['XAUUSD', 'CANCELLED']]);
  });

  it('never widens a stop by itself', async () => {
    await send(BUY);
    await send('Move SL to 4310');
    expect((await latest()).stopLoss).toBe(4315);
    expect((await approvals())[0]!.reasons[0]!.code).toBe('stop_wider');
  });

  it('asks before using an update from another source', async () => {
    await send(BUY);
    await send('Close gold', { source: 'YOUTUBE' });
    expect((await latest()).status).toBe('PENDING');
    expect((await approvals())[0]!.reasons[0]!.code).toBe('other_source');
  });

  it('records an update that matches nothing', async () => {
    await send('Close 50 percent.');
    expect(await logged('UPDATE_UNMATCHED')).toBe(1);
  });

  it('holds a signal whose trade is already being managed', async () => {
    await send(BUY);
    await send('TP1 hit, close 50% and move SL to entry');
    expect(await latest()).toMatchObject({ status: 'NEEDS_APPROVAL', stopLoss: 4315 });
    expect(await codes()).toEqual(['moved_on']);
  });

  it('lets a later message supply a missing stop, with approval', async () => {
    await send('Gold buy now 4320 TP 4330');
    expect((await latest()).status).toBe('REJECTED');
    await send('SL 4315');
    expect(await latest()).toMatchObject({ status: 'NEEDS_APPROVAL', stopLoss: 4315 });
    expect(await codes()).toEqual(['completed_later']);
  });
});

describe('edited messages', () => {
  it('applies a corrected price and keeps both versions', async () => {
    await send(BUY, { id: '5' });
    await send('Gold buy now 4320 SL 4316 TP 4325 4330', { id: '5' });
    expect(await signals()).toHaveLength(1);
    expect(await latest()).toMatchObject({ stopLoss: 4316, status: 'PENDING', version: 2 });
    expect((await ctx.db.query("SELECT revision FROM source_events WHERE external_id='5' ORDER BY 1")).rows.map((r) => r.revision)).toEqual([0, 1]);
  });
  it('holds the signal when the edit removes the instruction', async () => {
    await send(BUY, { id: '6' });
    await send('Deleted, will update later', { id: '6' });
    expect(await latest()).toMatchObject({ status: 'NEEDS_APPROVAL' });
    expect(await codes()).toEqual(['edited']);
  });
  it('ignores a change of wording', async () => {
    await send(BUY, { id: '7' });
    await send(`${BUY} good luck`, { id: '7' });
    expect(await latest()).toMatchObject({ status: 'PENDING', version: 1 });
  });
});

describe('decisions', () => {
  it('approves only what was on screen, once, and only when it is complete', async () => {
    await send('Buy now 4320 SL 4315 TP 4330');
    const [a] = await approvals();
    const s = a!.signal!;
    await expect(engine.approve(a!.id, userId, { version: s.version })).rejects.toThrow(/instrument is not clear/);
    await expect(engine.approve(a!.id, userId, { version: 99 })).rejects.toThrow(/changed while/);
    const edit = { instrument: 'XAUUSD', direction: 'BUY' as const, entryType: 'MARKET' as const, entryMin: 4320, entryMax: null, stopLoss: 4315, takeProfit: [4330] };
    await expect(engine.approve(a!.id, userId, { version: s.version, edit: { ...edit, stopLoss: null } })).rejects.toThrow(/no stop loss/);
    const twice = await Promise.allSettled([1, 2].map(() => engine.approve(a!.id, userId, { version: s.version, edit })));
    expect(twice.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await latest()).toMatchObject({ status: 'APPROVED', instrument: 'XAUUSD', entryMax: 4320 });
  });
  it('rejects', async () => {
    await send('Maybe buy gold 4320 SL 4315 TP 4330');
    await engine.reject((await approvals())[0]!.id, userId);
    expect((await latest()).status).toBe('REJECTED');
    expect(await approvals()).toEqual([]);
    await send('Buy gold 4320 SL 4315 TP 4330', { source: 'WHATSAPP' }); // the same trade, clearly worded
    expect(await latest()).toMatchObject({ status: 'REJECTED', reasons: [{ message: 'You already rejected this same trade.' }] });
  });
  it('asks again when an approved signal changes', async () => {
    await send('Maybe buy gold 4320 SL 4315 TP 4330');
    const [a] = await approvals();
    await engine.approve(a!.id, userId, { version: a!.signal!.version });
    await send('Move SL to 4317');
    expect(await latest()).toMatchObject({ status: 'NEEDS_APPROVAL', stopLoss: 4317 });
  });
});

describe('reliability', () => {
  it('processes each message once, even with several workers', async () => {
    for (let i = 0; i < 6; i++) await engine.ingest({ source: 'TELEGRAM', channelId: 'vip', externalId: `w${i}`, text: i % 2 ? `Move SL to ${4315 + i / 10}` : i ? 'Hello' : BUY, occurredAt: new Date() });
    const workers = [1, 2, 3].map(() => new SignalEngine(ctx.db, ctx.bus));
    await Promise.all(workers.map((w) => w.drain()));
    expect(await signals()).toHaveLength(1);
    expect(await latest()).toMatchObject({ stopLoss: 4315.5, version: 4 });
  });
  it('picks up messages stored before a restart', async () => {
    await engine.ingest({ source: 'TELEGRAM', channelId: 'vip', externalId: 'r1', text: BUY, occurredAt: new Date() });
    await new SignalEngine(ctx.db, ctx.bus).drain();
    expect(await signals()).toHaveLength(1);
  });
  it('skips a message that always fails, after retries, and says so', async () => {
    let calls = 0;
    const broken = new SignalEngine(ctx.db, ctx.bus, async () => { if (++calls <= 5) throw new Error('boom'); return null; });
    await engine.ingest({ source: 'TELEGRAM', channelId: 'vip', externalId: 'x1', text: 'bad', occurredAt: new Date() });
    await engine.ingest({ source: 'TELEGRAM', channelId: 'vip', externalId: 'x2', text: BUY, occurredAt: new Date() });
    for (let i = 0; i < 4; i++) await broken.drain();
    expect(await signals()).toHaveLength(0);
    await broken.drain();
    expect(await signals()).toHaveLength(1);
    expect(await logged('MESSAGE_FAILED')).toBe(1);
  });
});
