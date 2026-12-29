import { createHash } from 'node:crypto';
import type { ChartReading, ExtractedEvent, Reason, RiskConfig, Signal, SignalEdit, SignalLevels, SignalStatus, Source } from '@agent/shared';
import { stopPlan } from '@agent/shared';
import { audit, writeAudit, type AuditInput } from '../audit.js';
import type { Bus } from '../bus.js';
import { isConnectionError, transaction, type Db, type Queryable } from '../db/index.js';
import { HttpError } from '../errors.js';
import { getSettings } from '../settings.js';
import { TextReader } from '../chart/ocr.js';
import { pictureType } from '../chart/read.js';
import { doubtsOfOwnPicture, FROM_PICTURE, unknownWords } from '../chart/signal.js';
import type { AiOptions } from './ai.js';
import { extract, extractPicture, type Extraction } from './extract.js';
import { extractSpoken } from './speech.js';
import { leadingStream, leads } from '../youtube/store.js';
import { actionsOf } from '../paper/sim.js';
import { HEDGED, mentionsTrading } from './rules.js';
import { findSignals, levelsOf, loadPicture, OPEN, type StoredSignal } from './store.js';
import { dedupeKey, tradeKey, expiryOf, LIMIT_CODES, limitReasons, statusFor, validate } from './validate.js';

const DUPLICATE_HOURS = 6;
/** Signals for one instrument this close together are compared with each other. */
const RELATED_MINUTES = 30;
/** How long a signal rejected for having no stop can still be completed by a follow-up message. */
const COMPLETION_MINUTES = 10;
const UPDATE_DAYS = 7;
const MAX_ATTEMPTS = 5;
const PICTURE_ATTEMPTS = 3;
/** "cc" is the channel's way to write candle close. */
const RETEST = /\bre-?test|\bcc\b|\bcandle\s+(?:close|closing|closes)\b/i;

/** An attachment. Pictures are read; speech is kept for later. */
export interface Media {
  type: 'photo' | 'voice message' | 'video' | 'file' | 'poll' | 'story' | 'paid media';
  fileId?: string;
  /** Set instead of fileId when the owner's own account read the message. */
  messageId?: number;
  fileKey?: string;
  mimeType?: string;
  /** Attachments sent together share this. */
  group?: string;
}
const KIND: Partial<Record<Media['type'], string>> = { photo: 'IMAGE', 'voice message': 'VOICE', video: 'VIDEO' };

export interface Incoming {
  source: Source;
  channelId: string;
  externalId: string;
  text: string;
  occurredAt: Date;
  /** External id of the message this one replies to. */
  replyTo?: string;
  /** Name of the channel or chat, for display. */
  channel?: string;
  media?: Media;
  /** The picture itself, when it came with the message. Otherwise it is fetched before reading. */
  picture?: Buffer;
  /** What was said in a live stream, in words the rules can read. `text` keeps the original. */
  spoken?: string;
  /** The owner lets the agent act on this without asking, because the words and the picture agree. */
  trusted?: boolean;
  /** The picture's reading, when it was read before it was stored. */
  chart?: ChartReading;
  /** The market the owner chose for this source, used only when the message names none. */
  market?: string;
  /** Things the text alone does not show, such as crossed-out words. They always lead to a question. */
  doubts?: string[];
}

interface SourceEvent { id: string; source: Source; channel_id: string; external_id: string; revision: number; body: string | null; raw: Pick<Incoming, 'replyTo' | 'channel' | 'media' | 'doubts' | 'spoken' | 'market' | 'chart' | 'trusted'>; occurred_at: Date }
interface Context { tx: Queryable; source: SourceEvent; risk: RiskConfig; logs: AuditInput[]; extractor: string; chart?: ChartReading; actorId?: string }

/** Gets a picture from its source. Throws a readable reason when that fails, with `temporary` set when it is worth trying again. */
export type FetchPicture = (source: Source, media: Media, channelId: string) => Promise<Buffer>;

const describe = (s: SignalLevels) => `${s.direction ?? 'Unclear'} ${s.instrument ?? 'unknown instrument'}`;
const confirm = (code: string, message: string): Reason => ({ level: 'CONFIRM', code, message });
export const lockSignals = (tx: Queryable) => tx.query("SELECT pg_advisory_xact_lock(hashtext('aurumdesk-agent:signals'))");

export class SignalEngine {
  private readonly attempts = new Map<string, number>();
  private draining: Promise<void> | null = null;
  private again = false;
  private readonly reader = new TextReader();

  constructor(
    private readonly db: Db,
    private readonly bus: Bus,
    /** Returns the AI settings when the AI reader is on, else null. */
    private readonly ai: () => Promise<AiOptions | null> = async () => null,
    private readonly onAiResult: (error: string | null) => Promise<void> = async () => {},
    private readonly fetchPicture: FetchPicture = async () => { throw new Error('This source has no pictures.'); },
  ) {}

  close(): Promise<void> { return this.reader.close(); }

  /** Stores a message exactly as received. A repeat is ignored; a changed text becomes a new revision. */
  async ingest(m: Incoming): Promise<{ id: string; isNew: boolean }> {
    const clean = (s: string) => s.toWellFormed().replaceAll('\0', ''); // PostgreSQL cannot store these.
    const text = clean(m.text);
    // Crossing out a signal or replacing its chart is an edit too, although the words stay the same.
    const extra = [m.media?.fileKey, ...(m.doubts ?? [])].filter(Boolean);
    const hash = createHash('sha256').update([text, ...extra].join('\0')).digest('hex');
    const raw = { ...(m.replyTo && { replyTo: m.replyTo }), ...(m.channel && { channel: clean(m.channel) }), ...(m.media && { media: m.media }), ...(m.doubts?.length && { doubts: m.doubts }), ...(m.spoken !== undefined && { spoken: clean(m.spoken) }), ...(m.market && { market: m.market }), ...(m.chart && { chart: m.chart }), ...(m.trusted && { trusted: true }) };
    return transaction(this.db, async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`message:${m.source}:${m.channelId}:${m.externalId}`]);
      const { rows } = await tx.query<{ id: string; revision: number; content_hash: string }>(
        'SELECT id, revision, content_hash FROM source_events WHERE source=$1 AND channel_id=$2 AND external_id=$3 ORDER BY revision DESC LIMIT 1',
        [m.source, m.channelId, m.externalId]);
      const last = rows[0];
      if (last?.content_hash === hash) return { id: last.id, isNew: false };
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO source_events (source, channel_id, external_id, revision, kind, body, content_hash, raw, occurred_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [m.source, m.channelId, m.externalId, last ? last.revision + 1 : 0, m.media ? KIND[m.media.type] ?? 'OTHER' : m.spoken !== undefined ? 'TRANSCRIPT' : 'TEXT', text, hash, raw, m.occurredAt]);
      if (m.picture) await savePicture(tx, inserted.rows[0]!.id, m.picture);
      return { id: inserted.rows[0]!.id, isNew: true };
    });
  }

  /** Processes everything waiting, oldest first. Overlapping calls share one run. */
  drain(): Promise<void> {
    if (this.draining) { this.again = true; return this.draining; }
    this.draining = (async () => {
      do {
        this.again = false;
        await this.expire();
        for (let next; (next = await this.nextWaiting()); ) if (!(await this.attempt(next))) return;
      } while (this.again);
    })().finally(() => { this.draining = null; });
    return this.draining;
  }

  private async nextWaiting(): Promise<SourceEvent | undefined> {
    return (await this.db.query<SourceEvent>(
      `SELECT e.id, e.source, e.channel_id, e.external_id, e.revision, e.body, e.raw, e.occurred_at FROM source_events e
       WHERE NOT EXISTS (SELECT 1 FROM extractions x WHERE x.source_event_id = e.id) ORDER BY e.seq LIMIT 1`)).rows[0];
  }

  /** False means stop for now and retry later, so that a later message never overtakes this one. */
  private async attempt(event: SourceEvent): Promise<boolean> {
    try {
      const ai = await this.ai();
      const extraction = await this.read(event, ai);
      if (ai && (extraction.aiError || extraction.extractor.includes(ai.model))) await this.onAiResult(extraction.aiError ?? null);
      const { doubts, market } = event.raw;
      if (market) extraction.events = extraction.events.map((e) => (e.instrument || e.event_type !== 'NEW_TRADE' || e.ambiguities.some((a) => a.startsWith('More than one instrument')) ? e : { ...e, instrument: market, ambiguities: [...e.ambiguities, `No market was named, so ${market} is used, which you chose for this stream.`] }));
      if (doubts?.length) extraction.events = extraction.events.map((e) => withDoubts(e, doubts));
      await this.apply(event, extraction);
      this.attempts.delete(event.id);
      return true;
    } catch (e) {
      if (isConnectionError(e)) throw e;
      const n = (this.attempts.get(event.id) ?? 0) + 1;
      this.attempts.set(event.id, n);
      console.error(`[signals] message ${event.id}, attempt ${n}:`, e);
      if (n < MAX_ATTEMPTS) return false;
      // One message that can never be processed must not block all later ones.
      await this.db.query("INSERT INTO extractions (source_event_id, extractor, events, details) VALUES ($1,'failed','[]',$2) ON CONFLICT DO NOTHING", [event.id, { error: (e as Error).message }]);
      await audit(this.db, this.bus, { level: 'ERROR', category: 'AI', event: 'MESSAGE_FAILED', message: 'A message could not be processed and was skipped', data: { sourceEventId: event.id, reason: (e as Error).message } });
      this.attempts.delete(event.id);
      return true;
    }
  }

  private async read(event: SourceEvent, ai: AiOptions | null): Promise<Extraction> {
    const text = event.body ?? '';
    const { spoken, trusted } = event.raw;
    if (event.raw.media?.type !== 'photo') return spoken === undefined ? extract(text, ai) : extractSpoken(spoken);
    const picture = await this.pictureOf(event);
    if (spoken === undefined) return picture ? extractPicture(picture, text, this.reader, ai, event.raw.chart) : extract(text, ai);
    if (!picture) return extractSpoken(spoken);
    const x = await extractPicture(picture, spoken, this.reader, null, event.raw.chart);
    // Said while entering, so the trade starts now, at the price of the box. The price check still refuses one that ran away.
    return { ...x, events: x.events.map((e) => (e.event_type !== 'NEW_TRADE' ? e : { ...e, ...(e.entry && !/\b(?:limit|pending)\b/.test(spoken) && { entry: { ...e.entry, type: 'MARKET' as const } }), ambiguities: trusted ? e.ambiguities.filter((a) => a !== FROM_PICTURE && !a.startsWith('Conditions on the chart')) : e.ambiguities })) };
  }

  /** The stored picture, fetched and stored first if needed. Null when it cannot be had: the text is then used alone. */
  private async pictureOf(event: SourceEvent) {
    const stored = await loadPicture(this.db, event.id);
    if (stored) return stored;
    const { media } = event.raw;
    try {
      await savePicture(this.db, event.id, await this.fetchPicture(event.source, media!, event.channel_id));
      return await loadPicture(this.db, event.id);
    } catch (e) {
      if (isConnectionError(e)) throw e;
      // A short network problem is worth waiting for. After that, later messages must not wait any longer.
      if ((e as { temporary?: boolean }).temporary && (this.attempts.get(event.id) ?? 0) < PICTURE_ATTEMPTS - 1) throw e;
      await audit(this.db, this.bus, { level: 'WARN', category: 'SOURCE', event: 'PICTURE_FAILED', message: `A picture could not be loaded. ${(e as Error).message}`, data: { sourceEventId: event.id } });
      return null;
    }
  }

  private async apply(source: SourceEvent, x: Extraction): Promise<void> {
    const logs: AuditInput[] = [];
    const entries = await transaction(this.db, async (tx) => {
      await lockSignals(tx);
      const claimed = await tx.query('INSERT INTO extractions (source_event_id, extractor, events, details) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING 1',
        [source.id, x.extractor, JSON.stringify(x.events), { ...(x.aiError && { aiError: x.aiError }), ...(x.chart && { chart: x.chart }) }]);
      if (!claimed.rows.length) return [];
      if (x.aiError) logs.push({ level: 'WARN', category: 'AI', event: 'AI_FAILED', message: `${x.aiError} The agent's own reading was used instead.` });
      const { media, channel } = source.raw;
      if (x.chart?.problem && mentionsTrading(x.chart.text.join('\n')) && x.events.every((e) => e.event_type === 'COMMENTARY')) {
        logs.push({ level: 'WARN', category: 'SIGNAL', event: 'CHART_NOT_READ', message: `A chart${channel ? ` from ${channel}` : ''} could not be read, so check it yourself. ${x.chart.problem}` });
      }
      if (media && !x.chart && !source.body?.trim() && !media.group) {
        logs.push({ level: 'WARN', category: 'SOURCE', event: 'MEDIA_NOT_READ', message: `A ${media.type} without text arrived${channel ? ` from ${channel}` : ''}. It was not read, so check it yourself.` });
      }
      const c: Context = { tx, source, risk: (await getSettings(tx)).risk, logs, extractor: x.extractor, ...(x.chart && { chart: x.chart }) };
      if (!(source.revision > 0 && await this.applyEdit(c, x.events))) {
        for (const e of x.events) await this.applyEvent(c, e);
      }
      const written = [];
      for (const l of logs) written.push(await writeAudit(tx, { ...l, data: { ...l.data, sourceEventId: source.id } }));
      return written;
    });
    for (const payload of entries) this.bus.publish({ type: 'log', payload });
    this.bus.publish({ type: 'signals' });
  }

  private async applyEvent(c: Context, e: ExtractedEvent): Promise<void> {
    if (e.event_type === 'NEW_TRADE') return this.newTrade(c, e);
    if (e.event_type === 'COMMENTARY') return;
    if (e.event_type === 'UNKNOWN') {
      await this.record(c, null, e.event_type, { event: e });
      c.logs.push({ level: 'WARN', category: 'SIGNAL', event: 'MESSAGE_UNCLEAR', message: 'A message looks like an instruction but could not be understood' });
      return;
    }
    return this.update(c, e);
  }

  // ---- New trades -------------------------------------------------------

  private async newTrade(c: Context, read: ExtractedEvent): Promise<void> {
    const market = isOwnText(c) && !read.instrument && !read.ambiguities.some((a) => a.startsWith('More than one instrument')) ? await this.marketAt(c, read.entry?.min ?? null) : null;
    const e = market ? { ...read, instrument: market } : read;
    const levels = planned(c, e, levelsFrom(e));
    const own = isOwnPicture(c);
    const doubts = own ? doubtsOfOwnPicture(e.ambiguities, c.source.body ?? '', stopPlan(levels, c.risk.stopDistances).own) : doubtsOfOwnText(c, e);
    // Each doubt lowered the certainty, so one that the owner's rules answer gives it back.
    const confidence = Math.max(e.extraction_confidence, Math.min(0.95, Math.round((e.extraction_confidence + 0.2 * Math.max(0, e.ambiguities.length - doubts.length)) * 100) / 100));
    const reasons = validate(levels, { risk: c.risk, ambiguities: doubts, confidence });
    const closeOnly = c.risk.telegramCloseOnly && isPlan(c) && levels.entryType !== 'MARKET' && !NOW.test(c.source.body ?? '');
    if (own) reasons.push({ level: 'NOTE', code: 'own_picture', message: `Read from the picture you sent. It waits for the area and a candle close${closeOnly ? '' : ', then the retest'}.` });
    if (closeOnly && asksRetest(c, e)) reasons.push({ level: 'NOTE', code: 'close_only', message: 'The message speaks of a retest. Your rule is the candle close only, so the trade does not wait for the retest.' });
    if (market) reasons.push({ level: 'NOTE', code: 'market_by_price', message: `No market was named. Only ${market} trades near ${read.entry!.min}, so it is used.` });
    reasons.push(...mediaNote(c));
    const leader = c.source.source === 'TELEGRAM' ? await leadingStream(c.tx) : null;
    if (leader) reasons.push({ level: 'REJECT', code: 'stream_leads', message: `${leader} is live, so the stream decides and not Telegram.` });
    else reasons.push(...await this.compare(c, levels));
    const expires = expiryOf(c.source.occurred_at, levels.entryType, c.risk);
    let status: SignalStatus = statusFor(reasons);
    if (status !== 'REJECTED' && expires.getTime() <= Date.now()) {
      status = 'EXPIRED';
      reasons.unshift({ level: 'REJECT', code: 'expired', message: 'The message was already too old when it arrived.' });
    }
    // PostgreSQL requires max >= min, which the readers guarantee.
    const { rows } = await c.tx.query<{ id: string }>(
      `INSERT INTO signals (source_event_id, source, instrument, direction, entry_type, entry_min, entry_max, stop_loss, take_profit, timeframe,
         confidence, status, status_reasons, extraction, dedupe_key, signalled_at, expires_at, retest, close_only)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
      [c.source.id, c.source.source, levels.instrument, levels.direction, levels.entryType, levels.entryMin, levels.entryMax, levels.stopLoss, levels.takeProfit,
        e.timeframe, confidence, status, JSON.stringify(reasons), { extractor: c.extractor, event: e }, dedupeKey(levels), c.source.occurred_at, expires, own || needsRetest(c, e), closeOnly]);
    const id = rows[0]!.id;
    await this.record(c, id, 'NEW_TRADE', { levels, status, reasons });
    if (status === 'NEEDS_APPROVAL') await this.ask(c, id, reasons, e);
    this.report(c, { ...levels, id }, status, reasons);
  }

  /** The one market whose last price is near this one. Null when there is none, or more than one. */
  private async marketAt(c: Context, price: number | null): Promise<string | null> {
    if (!price) return null;
    const { rows } = await c.tx.query<{ name: string }>(`SELECT DISTINCT i.name FROM quotes q JOIN instruments i ON i.id = q.instrument_id
      WHERE i.name IS NOT NULL AND q.at > now() - interval '7 days' AND abs(q.bid - $1) <= q.bid * 0.05`, [price]);
    return rows.length === 1 ? rows[0]!.name : null;
  }

  /** Compares with recent signals from every source; pasted test messages only with each other. Never picks one of two that disagree. */
  private async compare(c: Context, levels: SignalLevels, exceptId?: string): Promise<Reason[]> {
    if (!levels.instrument || !levels.direction) return [];
    const at = c.source.occurred_at;
    // A chart can show a long and a short plan. They belong together and are no conflict.
    const all = (await findSignals(c.tx, `s.instrument = $1 AND s.source_event_id <> $6 AND s.status = ANY($2) AND s.signalled_at BETWEEN $3::timestamptz - make_interval(hours => $4) AND $3::timestamptz + interval '1 hour'
       AND (s.source = 'REPLAY') = ($5 = 'REPLAY')
       ORDER BY s.signalled_at DESC`, [levels.instrument, [...OPEN, 'REJECTED', 'CANCELLED', 'CLOSED'], at, DUPLICATE_HOURS, c.source.source, c.source.id])).filter((s) => s.id !== exceptId);
    let recent = all.filter((s) => OPEN.includes(s.status));
    // Going live on a plan that was posted before is one trade. The stream decides, so the waiting plan makes way for it.
    const replaced = c.source.source === 'YOUTUBE' ? recent.filter((s) => s.source === 'TELEGRAM' && s.status !== 'EXECUTED' && s.direction === levels.direction) : [];
    if (replaced.length && await leads(c.tx, c.source.channel_id)) {
      for (const s of replaced) await this.change(c, s, levelsOf(s), 'CANCELLED', [...s.reasons, { level: 'NOTE', code: 'stream_entered', message: `${c.source.raw.channel ?? 'The stream'} entered this trade live, so the live entry replaces this plan.` }], 'STATUS_CHANGE');
      recent = recent.filter((s) => !replaced.includes(s));
    }
    // A new plan from the owner is not held up by older ones that still wait for their answer. Those stay in Approvals, with a note.
    const notes: Reason[] = [];
    if (exceptId === undefined && (isOwnText(c) || isOwnPicture(c))) {
      const waiting = recent.filter((s) => s.status === 'NEEDS_APPROVAL' && s.source === 'TELEGRAM' && s.channelId === c.source.channel_id);
      for (const s of waiting) {
        const again = tradeKey(s) === tradeKey(levels);
        const note: Reason = { level: 'NOTE', code: 'newer_plan', message: again ? 'You sent this same plan again, so the new one is used.' : 'You sent a newer plan for this market.' };
        if (again || !s.reasons.some((r) => r.code === note.code)) await this.change(c, s, levelsOf(s), again ? 'CANCELLED' : 'NEEDS_APPROVAL', [...s.reasons, note], 'STATUS_CHANGE');
      }
      if (waiting.length) notes.push({ level: 'NOTE', code: 'older_waiting', message: 'An older plan for this market was never approved. It does not hold this one up.' });
      // Plans of the owner's own that wait for the retest do not contradict each other: the candle close decides which one is traded.
      // Only the same side at nearly the same price may be a correction, which would be traded twice.
      const waits = levels.entryType !== 'MARKET' && !NOW.test(c.source.body ?? '');
      const gap = (s: StoredSignal) => Math.abs((s.entryMin ?? 0) - (levels.entryMin ?? 0));
      const other = (s: StoredSignal) => waits && s.source === 'TELEGRAM' && s.channelId === c.source.channel_id && s.retest && s.entryMin !== null && levels.entryMin !== null
        && (s.direction !== levels.direction || (levels.stopLoss !== null && gap(s) >= Math.abs(levels.entryMin - levels.stopLoss)));
      recent = recent.filter((s) => !waiting.includes(s) && !other(s));
      all.splice(0, all.length, ...all.filter((s) => !waiting.includes(s)));
    }
    const twin = recent.find((s) => tradeKey(s) === tradeKey(levels));
    if (twin) return [{ level: 'REJECT', code: 'duplicate', message: `The same trade was already received from ${twin.source.toLowerCase()} at ${twin.signalledAt.slice(11, 16)} UTC.` }];

    const reasons: Reason[] = notes;
    // A late copy must not bring back a trade that you or the presenter already ended.
    const ended = all.find((s) => !OPEN.includes(s.status) && tradeKey(s) === tradeKey(levels));
    if (ended?.reasons.some((r) => r.code === 'rejected_by_user')) return [{ level: 'REJECT', code: 'duplicate', message: 'You already rejected this same trade.' }];
    if (ended && ended.status !== 'REJECTED') reasons.push(confirm('already_ended', `The same trade was already ${ended.status.toLowerCase()}.`));
    for (const s of recent.filter((r) => Math.abs(at.getTime() - Date.parse(r.signalledAt)) <= RELATED_MINUTES * 60_000)) {
      const who = s.source === c.source.source ? 'An earlier signal' : `A signal from ${s.source.toLowerCase()}`;
      if (s.direction && s.direction !== levels.direction) {
        reasons.push(confirm('conflict_direction', `${who} says ${s.direction.toLowerCase()} ${s.instrument}.`));
        // The earlier signal is in doubt too, until a person decides.
        if (s.status === 'PENDING') await this.change(c, s, levelsOf(s), 'NEEDS_APPROVAL', [...s.reasons, confirm('conflict_direction', `A later signal says ${levels.direction.toLowerCase()} ${s.instrument}.`)], 'STATUS_CHANGE');
      } else if (s.direction) {
        reasons.push(confirm('conflict_levels', `${who} for the same trade has different prices: ${summary(s)}.`));
      }
    }
    return reasons;
  }

  // ---- Updates ----------------------------------------------------------

  private async update(c: Context, e: ExtractedEvent): Promise<void> {
    const { source } = c;
    const matches = (s: StoredSignal) => (!e.instrument || s.instrument === e.instrument) && (!e.direction || s.direction === e.direction);
    const givesPrice = e.stop_loss !== null || e.take_profit.length > 0;
    const all = (await findSignals(c.tx, `s.signalled_at BETWEEN $1::timestamptz - make_interval(days => $2) AND $1::timestamptz
        AND (s.source = 'REPLAY') = ($6 = 'REPLAY')
        AND (s.status = ANY($3) OR ($4 AND s.status = 'REJECTED' AND s.signalled_at > $1::timestamptz - make_interval(mins => $5)
          AND s.status_reasons @> '[{"code":"stop_missing"}]' AND jsonb_array_length(jsonb_path_query_array(s.status_reasons, '$[*] ? (@.level == "REJECT")')) = 1))
        ORDER BY s.signalled_at DESC, s.created_at DESC`,
    [source.occurred_at, UPDATE_DAYS, OPEN, givesPrice, COMPLETION_MINUTES, source.source]));

    const sameChannel = all.filter((s) => s.source === source.source && s.channelId === source.channel_id);
    const replied = source.raw.replyTo ? sameChannel.filter((s) => s.externalId === source.raw.replyTo) : [];
    const doubts = e.ambiguities.map((a) => confirm('ambiguous', a));
    let candidates = replied.filter(matches);
    if (replied.length && !candidates.length) {
      candidates = replied;
      doubts.push(confirm('reply_mismatch', 'The message names a different trade from the one it replies to.'));
    }
    if (!replied.length) {
      candidates = sameChannel.filter(matches);
      if (!candidates.length) {
        candidates = all.filter((s) => s.source !== source.source || s.channelId !== source.channel_id).filter(matches);
        if (candidates.length) doubts.push(confirm('other_source', 'The update came from a different source than the signal.'));
      }
    }

    if (!candidates.length) {
      await this.record(c, null, e.event_type, { event: e, matched: 0 });
      c.logs.push({ level: 'WARN', category: 'SIGNAL', event: 'UPDATE_UNMATCHED', message: `${updateText(e)}: no open signal matches` });
      return;
    }
    if (candidates.length > 1) doubts.push(confirm('several_matches', `${candidates.length} open signals match this update.`));
    if (!doubts.length) doubts.push(...riskDoubts(candidates[0]!, e));
    if (doubts.length) {
      await c.tx.query(`INSERT INTO approvals (kind, source_event_id, candidate_ids, reasons, proposed) VALUES ('UPDATE',$1,$2,$3,$4)`,
        [source.id, candidates.map((s) => s.id), JSON.stringify(doubts), e]);
      await this.record(c, null, e.event_type, { event: e, candidates: candidates.map((s) => s.id) });
      c.logs.push({ level: 'WARN', category: 'SIGNAL', event: 'UPDATE_NEEDS_APPROVAL', message: `${updateText(e)}: needs your decision` });
      return;
    }
    await this.applyUpdate(c, candidates[0]!, e);
  }

  private async applyUpdate(c: Context, s: StoredSignal, e: ExtractedEvent): Promise<void> {
    c.logs.push({ category: 'SIGNAL', event: 'SIGNAL_UPDATED', message: `${updateText(e)}: applied to ${describe(s)}`, data: { signalId: s.id } });
    if (s.status !== 'EXECUTED' && (e.event_type === 'CANCEL_SIGNAL' || e.event_type === 'CLOSE_TRADE')) {
      const status = e.event_type === 'CANCEL_SIGNAL' ? 'CANCELLED' : 'CLOSED';
      return this.change(c, s, levelsOf(s), status, s.reasons, e.event_type, e);
    }
    const levels = levelsOf(s);
    if (e.entry) Object.assign(levels, { entryMin: e.entry.min, entryMax: e.entry.max });
    if (e.stop_loss !== null) levels.stopLoss = e.stop_loss;
    if (e.take_profit.length) levels.takeProfit = e.take_profit;
    if (s.status === 'EXECUTED') {
      // The signal keeps a record. The engine that holds the trade carries it out, or says why not.
      for (const a of actionsOf(e)) await c.tx.query('INSERT INTO trade_actions (signal_id, action, actor_id) VALUES ($1,$2,$3)', [s.id, a, c.actorId ?? null]);
    }
    if (s.status === 'EXECUTED') return this.change(c, s, levels, 'EXECUTED', s.reasons, e.event_type, e);

    const reasons = validate(levels, { risk: c.risk, ambiguities: s.event.ambiguities, confidence: s.confidence });
    // Comparisons with other signals still stand.
    reasons.push(...s.reasons.filter((r) => ['conflict_direction', 'conflict_levels', 'already_ended', 'moved_on', 'edited', 'media_not_read'].includes(r.code)));
    if (e.stop_to_breakeven || e.target_reached !== null || e.event_type === 'PARTIAL_CLOSE') {
      if (!reasons.some((r) => r.code === 'moved_on')) reasons.push(confirm('moved_on', 'The presenter is already managing this trade, so its entry has probably passed.'));
    }
    if (s.status === 'REJECTED') reasons.push(confirm('completed_later', 'The stop loss came in a later message.'));
    await this.change(c, s, levels, statusFor(reasons), reasons, e.event_type, e);
  }

  // ---- Edited messages --------------------------------------------------

  /** Returns false when the edit should be read like a new message. */
  private async applyEdit(c: Context, events: ExtractedEvent[]): Promise<boolean> {
    const { source } = c;
    const earlier = await findSignals(c.tx, 'e.source = $1 AND e.channel_id = $2 AND e.external_id = $3 AND s.status = ANY($4)',
      [source.source, source.channel_id, source.external_id, OPEN]);
    if (!earlier.length) return this.editWithoutOpenSignal(c, events);
    // The usual case for a chart with two plans whose caption was corrected.
    if (same((await this.previousEvents(c)).map(eventKey), events.map(eventKey))) return true;
    c.logs.push({ category: 'SIGNAL', event: 'MESSAGE_EDITED', message: `The message behind ${earlier.map(describe).join(' and ')} was edited` });

    const trades = events.filter((e) => e.event_type === 'NEW_TRADE');
    const e = trades[0];
    const only = earlier[0]!;
    if (earlier.length === 1 && trades.length === 1 && events.length === 1 && only.status !== 'EXECUTED' && e) {
      if (eventKey(e) === eventKey(only.event)) return true; // Only the wording changed.
      // Only what the edit changed. Later messages may have moved the stop since, and that must stand.
      const levels = planned(c, e, levelsFrom(e));
      const before = planned(c, only.event, levelsFrom(only.event));
      const now = levelsOf(only);
      if (same(levels.stopLoss, before.stopLoss)) levels.stopLoss = now.stopLoss;
      if (same(levels.takeProfit, before.takeProfit)) levels.takeProfit = now.takeProfit;
      if (same([levels.entryType, levels.entryMin, levels.entryMax], [before.entryType, before.entryMin, before.entryMax])) Object.assign(levels, { entryType: now.entryType, entryMin: now.entryMin, entryMax: now.entryMax });
      if (levels.instrument === before.instrument) levels.instrument = now.instrument;
      if (levels.direction === before.direction) levels.direction = now.direction;
      if (dedupeKey(levels) === dedupeKey(only) && !e.ambiguities.length) return true;
      const reasons = validate(levels, { risk: c.risk, ambiguities: e.ambiguities, confidence: e.extraction_confidence });
      reasons.push(...await this.compare(c, levels, only.id), ...only.reasons.filter((r) => r.code === 'moved_on'), ...mediaNote(c));
      await c.tx.query('UPDATE signals SET extraction = $2, confidence = $3, retest = $4 WHERE id = $1', [only.id, { extractor: c.extractor, event: e }, e.extraction_confidence, needsRetest(c, e)]);
      await this.change(c, only, levels, statusFor(reasons), reasons, 'STATUS_CHANGE', e, 'edited');
      this.report(c, { ...levels, id: only.id }, statusFor(reasons), reasons);
      return true;
    }
    for (const s of earlier) {
      const reasons = [...s.reasons, confirm('edited', 'The original message was edited and no longer gives the same instruction.')];
      // An executed trade is not undone by an edit, but the doubt is recorded.
      await this.change(c, s, levelsOf(s), s.status === 'EXECUTED' ? 'EXECUTED' : 'NEEDS_APPROVAL', reasons, 'STATUS_CHANGE', undefined, 'edited');
    }
    return true;
  }

  private async previousEvents({ tx, source }: Context): Promise<ExtractedEvent[]> {
    return (await tx.query<{ events: ExtractedEvent[] }>(
      `SELECT x.events FROM extractions x JOIN source_events e ON e.id = x.source_event_id
       WHERE e.source = $1 AND e.channel_id = $2 AND e.external_id = $3 AND e.revision < $4 ORDER BY e.revision DESC LIMIT 1`,
      [source.source, source.channel_id, source.external_id, source.revision])).rows[0]?.events ?? [];
  }

  /** Nothing is open for this message. An edit must not repeat an instruction, or bring back a trade that ended. */
  private async editWithoutOpenSignal(c: Context, events: ExtractedEvent[]): Promise<boolean> {
    const { source } = c;
    const key = [source.source, source.channel_id, source.external_id];
    const previous = await this.previousEvents(c);
    if (previous.map(eventKey).join() === events.map(eventKey).join()) return true;
    const ended = (await findSignals(c.tx, 'e.source = $1 AND e.channel_id = $2 AND e.external_id = $3', key))
      .some((s) => ['CANCELLED', 'CLOSED'].includes(s.status) || s.reasons.some((r) => r.code === 'rejected_by_user'));
    const acted = previous.some((e) => !['NEW_TRADE', 'COMMENTARY', 'UNKNOWN'].includes(e.event_type));
    const doubt = ended ? 'This is an edit of a message whose trade already ended.' : acted ? 'This message was edited after its first version was already used.' : null;
    if (doubt) for (const [i, e] of events.entries()) events[i] = withDoubts(e, [doubt]);
    return false;
  }

  // ---- Decisions --------------------------------------------------------

  async approve(approvalId: string, actorId: string, input: { version?: number; edit?: SignalEdit; signalId?: string }): Promise<void> {
    await this.decide(approvalId, actorId, async (c, a) => {
      if (a.kind === 'UPDATE') {
        if (!input.signalId || !a.candidate_ids.includes(input.signalId)) throw new HttpError(400, 'Choose which signal this update belongs to.');
        const s = (await findSignals(c.tx, 's.id = $1', [input.signalId]))[0]!;
        if (s.status !== 'REJECTED' && !OPEN.includes(s.status)) throw new HttpError(409, 'That signal is no longer open.');
        const e = a.proposed as ExtractedEvent;
        if (e.event_type === 'PARTIAL_CLOSE' && e.close_percent === null) throw new HttpError(422, 'The message does not say how much to close, so it cannot be applied. Reject it.');
        await this.applyUpdate(c, s, e);
        return { choice: s.id };
      }
      const s = (await findSignals(c.tx, 's.id = $1', [a.signal_id]))[0]!;
      if (input.version !== s.version) throw new HttpError(409, 'This signal changed while you were looking at it. Check it again.');
      if (s.expiresAt && Date.parse(s.expiresAt) <= Date.now()) throw new HttpError(409, 'This signal has expired.');
      const levels = input.edit ? { ...input.edit } : levelsOf(s);
      if (levels.entryMin !== null && levels.entryMax !== null && levels.entryMin > levels.entryMax) [levels.entryMin, levels.entryMax] = [levels.entryMax, levels.entryMin];
      levels.entryMin ??= levels.entryMax;
      levels.entryMax ??= levels.entryMin;
      const blocking = [...validate(levels, { risk: c.risk, ambiguities: [], confidence: 1 }), ...await this.compare(c, levels, s.id)].filter((r) => r.level === 'REJECT' || r.level === 'FIX');
      if (blocking.length) throw new HttpError(422, blocking.map((r) => r.message).join(' '));
      // Entering prices by hand answers the questions about those prices.
      const reasons = input.edit ? [...s.reasons.filter((r) => !LIMIT_CODES.includes(r.code)), ...limitReasons(levels, c.risk)] : s.reasons;
      await this.change(c, s, levels, 'APPROVED', reasons, 'STATUS_CHANGE', undefined, 'approved', a.id);
      c.logs.push({ category: 'SIGNAL', event: 'SIGNAL_APPROVED', message: `${describe(levels)} approved${input.edit ? ' with changes' : ''}`, actorId, data: { signalId: s.id, from: levelsOf(s), to: levels } });
      return { edited: input.edit ? levels : null };
    }, 'APPROVED');
  }

  async reject(approvalId: string, actorId: string): Promise<void> {
    await this.decide(approvalId, actorId, async (c, a) => {
      if (a.kind === 'UPDATE') {
        c.logs.push({ category: 'SIGNAL', event: 'UPDATE_REJECTED', message: `${updateText(a.proposed as ExtractedEvent)}: rejected`, actorId });
        return {};
      }
      const s = (await findSignals(c.tx, 's.id = $1', [a.signal_id]))[0]!;
      await this.change(c, s, levelsOf(s), 'REJECTED', [...s.reasons, { level: 'REJECT', code: 'rejected_by_user', message: 'You rejected this signal.' }], 'STATUS_CHANGE', undefined, 'rejected', a.id);
      c.logs.push({ category: 'SIGNAL', event: 'SIGNAL_REJECTED', message: `${describe(s)} rejected`, actorId, data: { signalId: s.id } });
      return {};
    }, 'REJECTED');
  }

  private async decide(
    id: string, actorId: string,
    fn: (c: Context, a: { id: string; kind: string; signal_id: string | null; candidate_ids: string[]; proposed: unknown }) => Promise<object>,
    decision: 'APPROVED' | 'REJECTED',
  ): Promise<void> {
    const entries = await transaction(this.db, async (tx) => {
      await lockSignals(tx);
      const { rows } = await tx.query('SELECT * FROM approvals WHERE id = $1 FOR UPDATE', [id]);
      const a = rows[0];
      if (!a) throw new HttpError(404, 'This request does not exist.');
      if (a.decision) throw new HttpError(409, 'This was already decided.');
      const source = (await tx.query<SourceEvent>('SELECT * FROM source_events WHERE id = $1', [a.source_event_id])).rows[0]!;
      const c: Context = { tx, source, risk: (await getSettings(tx)).risk, logs: [], extractor: 'user', actorId };
      const edited = await fn(c, a);
      await tx.query('UPDATE approvals SET decision=$2, decided_by=$3, decided_at=now(), edited=$4 WHERE id=$1', [id, decision, actorId, edited]);
      const written = [];
      for (const l of c.logs) written.push(await writeAudit(tx, { actorId, ...l }));
      return written;
    });
    for (const payload of entries) this.bus.publish({ type: 'log', payload });
    this.bus.publish({ type: 'signals' });
  }

  /** After the owner changed the limits: waiting signals are judged by the new ones. */
  async recheck(): Promise<void> {
    const changed = await transaction(this.db, async (tx) => {
      await lockSignals(tx);
      const { risk } = await getSettings(tx);
      let n = 0;
      for (const s of await findSignals(tx, "s.status IN ('PENDING','NEEDS_APPROVAL','APPROVED')", [])) {
        const old = s.reasons.filter((r) => LIMIT_CODES.includes(r.code)), found = limitReasons(s, risk);
        if (same(old.map((r) => r.message), found.map((r) => r.message))) continue;
        // What you approved stays approved, unless the new limits raise a new question.
        if (s.status === 'APPROVED' && found.every((r) => old.some((o) => o.code === r.code))) continue;
        const reasons = [...s.reasons.filter((r) => !LIMIT_CODES.includes(r.code)), ...found];
        const c = { tx, source: { id: null } as unknown as SourceEvent, risk, logs: [], extractor: '' };
        await this.change(c, s, levelsOf(s), statusFor(reasons), reasons, 'STATUS_CHANGE', undefined, 'limits');
        n++;
      }
      return n;
    });
    if (changed) this.bus.publish({ type: 'signals' });
  }

  /** Ends signals nobody acted on in time, and update requests older than a day. */
  async expire(): Promise<void> {
    const entries = await transaction(this.db, async (tx) => {
      await lockSignals(tx);
      const old = await findSignals(tx, "s.status IN ('PENDING','NEEDS_APPROVAL','APPROVED') AND s.expires_at <= now()", []);
      const written = [];
      for (const s of old) {
        const c = { tx, source: { id: null } as unknown as SourceEvent, risk: null as unknown as RiskConfig, logs: [], extractor: '' };
        await this.change(c, s, levelsOf(s), 'EXPIRED', [...s.reasons, { level: 'REJECT', code: 'expired', message: 'Nobody acted on it in time.' }], 'STATUS_CHANGE');
        written.push(await writeAudit(tx, { category: 'SIGNAL', event: 'SIGNAL_EXPIRED', message: `${describe(s)} expired`, data: { signalId: s.id } }));
      }
      await tx.query("UPDATE approvals SET decision='EXPIRED', decided_at=now() WHERE decision IS NULL AND kind='UPDATE' AND requested_at < now() - interval '24 hours'");
      return written;
    });
    if (!entries.length) return;
    for (const payload of entries) this.bus.publish({ type: 'log', payload });
    this.bus.publish({ type: 'signals' });
  }

  // ---- For the engine that trades ----------------------------------------

  /** Records what became of a signal's trade. Call it in the transaction that changes the trade, after taking `lockSignals`. */
  async settle(tx: Queryable, id: string, status: 'EXECUTED' | 'CLOSED' | 'EXPIRED' | 'NEEDS_APPROVAL', why: string, reasons: Reason[] = []): Promise<void> {
    const s = (await findSignals(tx, 's.id = $1', [id]))[0]!;
    const c = { tx, source: { id: null } as unknown as SourceEvent, risk: null as unknown as RiskConfig, logs: [], extractor: '' };
    await this.change(c, s, levelsOf(s), status, [...s.reasons.filter((r) => !reasons.some((n) => n.code === r.code)), ...reasons], 'STATUS_CHANGE', undefined, why);
  }

  /** The owner withdraws a signal that is waiting for its price. */
  async withdraw(id: string, actorId: string): Promise<void> {
    const entry = await transaction(this.db, async (tx) => {
      await lockSignals(tx);
      const s = (await findSignals(tx, 's.id = $1', [id]))[0];
      if (!s || !['PENDING', 'APPROVED'].includes(s.status)) throw new HttpError(409, 'This order is no longer waiting.');
      const c = { tx, source: { id: null } as unknown as SourceEvent, risk: null as unknown as RiskConfig, logs: [], extractor: '' };
      await this.change(c, s, levelsOf(s), 'CANCELLED', s.reasons, 'STATUS_CHANGE', undefined, 'withdrawn');
      return writeAudit(tx, { category: 'SIGNAL', event: 'SIGNAL_WITHDRAWN', message: `${describe(s)}: waiting order cancelled`, actorId, data: { signalId: id } });
    });
    this.bus.publish({ type: 'log', payload: entry });
    this.bus.publish({ type: 'signals' });
  }

  // ---- Shared -----------------------------------------------------------

  /** The only way a signal changes: new state, permanent event and approval request move together. */
  private async change(
    c: Context, s: StoredSignal, levels: SignalLevels, status: SignalStatus, reasons: Reason[], type: string,
    event?: ExtractedEvent, why?: string, decidingApproval?: string,
  ): Promise<void> {
    await c.tx.query(
      `UPDATE signals SET instrument=$2, direction=$3, entry_type=$4, entry_min=$5, entry_max=$6, stop_loss=$7, take_profit=$8, status=$9, status_reasons=$10, dedupe_key=$11, version=version+1 WHERE id=$1`,
      [s.id, levels.instrument, levels.direction, levels.entryType, levels.entryMin, levels.entryMax, levels.stopLoss, levels.takeProfit, status, JSON.stringify(reasons), dedupeKey(levels)]);
    await this.record(c, s.id, type, { from: { levels: levelsOf(s), status: s.status }, to: { levels, status }, ...(event && { event }), ...(why && { why }) });
    if (status === 'NEEDS_APPROVAL') await this.ask(c, s.id, reasons, event ?? s.event);
    else await c.tx.query("UPDATE approvals SET decision=$2, decided_at=now() WHERE signal_id=$1 AND decision IS NULL AND id IS DISTINCT FROM $3", [s.id, status === 'EXPIRED' ? 'EXPIRED' : 'SUPERSEDED', decidingApproval ?? null]);
  }

  private async ask(c: Context, signalId: string, reasons: Reason[], e: ExtractedEvent): Promise<void> {
    await c.tx.query(`INSERT INTO approvals (signal_id, source_event_id, reasons, proposed)
      SELECT id, source_event_id, $2, $3 FROM signals WHERE id = $1 ON CONFLICT (signal_id) WHERE decision IS NULL AND kind = 'NEW_TRADE' DO NOTHING`, [signalId, JSON.stringify(reasons), e]);
  }

  private async record(c: Context, signalId: string | null, type: string, payload: object): Promise<void> {
    await c.tx.query('INSERT INTO signal_events (signal_id, source_event_id, event_type, payload) VALUES ($1,$2,$3,$4)', [signalId, c.source.id, type, payload]);
  }

  private report(c: Context, s: SignalLevels & { id: string }, status: SignalStatus, reasons: Reason[]): void {
    const why = reasons.filter((r) => r.level !== 'NOTE').map((r) => r.message).join(' ');
    const text: Partial<Record<SignalStatus, string>> = {
      PENDING: 'signal is clear', NEEDS_APPROVAL: `signal needs approval. ${why}`, REJECTED: `signal rejected. ${why}`, EXPIRED: `signal rejected. ${why}`,
    };
    c.logs.push({ level: status === 'PENDING' ? 'INFO' : 'WARN', category: 'SIGNAL', event: `SIGNAL_${status}`, message: `${describe(s)} ${text[status] ?? status}`, data: { signalId: s.id } });
  }
}

const levelsFrom = (e: ExtractedEvent): SignalLevels => ({
  instrument: e.instrument, direction: e.direction, entryType: e.entry?.type ?? null, entryMin: e.entry?.min ?? null,
  entryMax: e.entry?.max ?? null, stopLoss: e.stop_loss, takeProfit: e.take_profit,
});
/** Who says that they enter now no longer waits for what is written on their chart. */
const asksRetest = (c: Context, e: ExtractedEvent) => RETEST.test(c.source.raw.spoken ?? [c.source.body ?? '', ...e.ambiguities].join('\n'));
const NOW = /\b(?:now|instant(?:ly)?|immediately|cmp)\b/i;
/** The owner's rule: what comes from Telegram is a plan, unless it says "now". Its area has to be reached and retested. */
const isPlan = (c: Context) => c.risk.telegramRetest && c.source.source === 'TELEGRAM';
const needsRetest = (c: Context, e: ExtractedEvent) => asksRetest(c, e) || (isPlan(c) && !NOW.test(c.source.body ?? ''));
/** "Buy above 4328, cc needed" waits at its level. It is not an order to enter now, whatever the level's distance. */
const planned = (c: Context, e: ExtractedEvent, l: SignalLevels): SignalLevels =>
  l.entryType === 'MARKET' && l.entryMin !== null && !NOW.test(c.source.body ?? '') && (asksRetest(c, e) || isPlan(c)) ? { ...l, entryType: asksRetest(c, e) && !isOwnText(c) ? 'STOP' : 'LIMIT' } : l;
/** A plan the owner wrote to the bot themselves. "After retest" is their own rule: the area, a candle close out of it, and the return. */
const isOwnText = (c: Context) => isPlan(c) && c.source.channel_id.startsWith('inbox:') && !c.source.raw.media;
/** Asking for nothing but that rule is no reason to ask back. Any other word still is, and the question names it. */
const doubtsOfOwnText = (c: Context, e: ExtractedEvent) => {
  if (!isOwnText(c)) return e.ambiguities;
  // "old short 3605" is "gold" that lost its first letter. The price has to agree, see marketAt.
  const words = unknownWords((c.source.body ?? '').replace(/^\W*old\s+(?=(?:buy|sell|long|short|entry)\b)/i, 'gold '));
  return e.ambiguities.flatMap((a) => (a !== HEDGED ? [a] : words.length ? [`These words may be a condition: ${words.slice(0, 8).join(', ')}.`] : []));
};
/** A chart the owner sent to the bot themselves, in a chat they allowed. Not a channel's, not a forwarded one, and not with "now". */
const isOwnPicture = (c: Context) => c.risk.ownPictures && c.source.source === 'TELEGRAM' && c.source.channel_id.startsWith('inbox:') && c.source.revision === 0 && !!c.chart?.plans.length && !NOW.test(c.source.body ?? '');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Equal for two readings that say the same thing. Field order is fixed because the database does not keep it. */
const eventKey = (e: ExtractedEvent) => JSON.stringify([e.event_type, dedupeKey(levelsFrom(e)), e.stop_to_breakeven, e.target_reached, e.close_percent, e.ambiguities]);
const withDoubts = (e: ExtractedEvent, doubts: string[]): ExtractedEvent => (e.event_type === 'COMMENTARY' ? e : { ...e, ambiguities: [...e.ambiguities, ...doubts] });
const mediaNote = ({ source: { raw: { media } }, chart }: Context): Reason[] => (media && !chart?.plans.length ? [{ level: 'NOTE', code: 'media_not_read', message: chart ? 'No trade was found on the attached picture.' : `The attached ${media.type} was not read.` }] : []);

async function savePicture(q: Queryable, id: string, bytes: Buffer): Promise<void> {
  const type = await pictureType(bytes);
  if (!type) throw new Error('The file is not a picture that can be read.');
  await q.query(`INSERT INTO media_assets (source_event_id, kind, mime_type, sha256, size_bytes, bytes) VALUES ($1,'IMAGE',$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [id, type, createHash('sha256').update(bytes).digest('hex'), bytes.length, bytes]);
}

/** Moving a stop further away raises the risk of the trade, so it is never automatic. */
function riskDoubts(s: Signal, e: ExtractedEvent): Reason[] {
  if (e.event_type === 'CANCEL_SIGNAL' && s.status === 'EXECUTED') return [confirm('already_open', 'This trade is already open, so cancelling it means closing it.')];
  // An open trade has its own stop, and the engine that holds it never moves that further away.
  if (s.status === 'EXECUTED' || e.stop_loss === null || s.stopLoss === null || !s.direction) return [];
  const wider = s.direction === 'BUY' ? e.stop_loss < s.stopLoss : e.stop_loss > s.stopLoss;
  return wider ? [confirm('stop_wider', `This moves the stop loss further away, from ${s.stopLoss} to ${e.stop_loss}.`)] : [];
}

const summary = (s: Signal) =>
  [s.entryMin === null ? null : `entry ${s.entryMin === s.entryMax ? s.entryMin : `${s.entryMin} to ${s.entryMax}`}`, `stop ${s.stopLoss ?? 'none'}`, `target ${s.takeProfit.join(', ') || 'none'}`].filter(Boolean).join(', ');

export function updateText(e: ExtractedEvent): string {
  switch (e.event_type) {
    case 'SL_UPDATE': return e.stop_to_breakeven ? 'Move stop to breakeven' : `Move stop to ${e.stop_loss}`;
    case 'TP_UPDATE': return e.target_reached !== null ? `Target ${e.target_reached} reached` : `Change target to ${e.take_profit.join(', ')}`;
    case 'ENTRY_UPDATE': return `Change entry to ${e.entry?.min}`;
    case 'PARTIAL_CLOSE': return e.close_percent === null ? 'Close part of the trade' : `Close ${e.close_percent}%`;
    case 'CLOSE_TRADE': return 'Close the trade';
    case 'CANCEL_SIGNAL': return 'Cancel the signal';
    default: return 'Update';
  }
}
