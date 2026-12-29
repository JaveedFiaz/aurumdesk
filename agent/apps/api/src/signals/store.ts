import type { Approval, ExtractedEvent, Message, Reason, Signal, SignalEvent, SignalLevels, SignalStatus, Source } from '@agent/shared';
import type { PictureType } from '../chart/read.js';
import type { Queryable } from '../db/index.js';

export const OPEN: SignalStatus[] = ['PENDING', 'NEEDS_APPROVAL', 'APPROVED', 'EXECUTED'];

interface Row {
  id: string; version: number; source: Source; instrument: string | null; direction: Signal['direction']; entry_type: Signal['entryType'];
  entry_min: string | null; entry_max: string | null; stop_loss: string | null; take_profit: string[]; timeframe: string | null;
  confidence: string; status: SignalStatus; status_reasons: Reason[]; retest: boolean; close_only: boolean; signalled_at: Date; expires_at: Date | null;
  body: string | null; channel: string | null; extraction: { extractor: string; event: ExtractedEvent }; channel_id: string; external_id: string; picture_of: string | null;
}
/** A signal with the details only the engine needs. */
export type StoredSignal = Signal & { channelId: string; externalId: string; event: ExtractedEvent };

const SELECT = `SELECT s.id, s.version, s.source, s.instrument, s.direction, s.entry_type, s.entry_min, s.entry_max, s.stop_loss, s.take_profit,
  s.timeframe, s.confidence, s.status, s.status_reasons, s.retest, s.close_only, s.signalled_at, s.expires_at, s.extraction, e.body, e.raw->>'channel' AS channel, e.channel_id, e.external_id,
  (SELECT m.source_event_id FROM media_assets m WHERE m.source_event_id = e.id LIMIT 1) AS picture_of
  FROM signals s JOIN source_events e ON e.id = s.source_event_id`;

const num = (v: string | null) => (v === null ? null : Number(v));

const toStored = (r: Row): StoredSignal => ({
  id: r.id, version: r.version, source: r.source, channel: r.channel, instrument: r.instrument, direction: r.direction, entryType: r.entry_type,
  entryMin: num(r.entry_min), entryMax: num(r.entry_max), stopLoss: num(r.stop_loss), takeProfit: r.take_profit.map(Number),
  timeframe: r.timeframe, confidence: Number(r.confidence), status: r.status, reasons: r.status_reasons, retest: r.retest, closeOnly: r.close_only,
  signalledAt: r.signalled_at.toISOString(), expiresAt: r.expires_at?.toISOString() ?? null, text: r.body ?? '',
  extractor: r.extraction.extractor, pictureOf: r.picture_of, channelId: r.channel_id, externalId: r.external_id, event: r.extraction.event,
});

/** `where` is always a constant from this codebase; values go in `params`. */
export async function findSignals(q: Queryable, where: string, params: unknown[]): Promise<StoredSignal[]> {
  return (await q.query<Row>(`${SELECT} WHERE ${where}`, params)).rows.map(toStored);
}

const toSignal = ({ channelId: _c, externalId: _x, event: _e, ...s }: StoredSignal): Signal => s;

export interface SignalFilter { source?: Source; instrument?: string; direction?: 'BUY' | 'SELL'; status?: SignalStatus; before?: string; limit: number }

export async function listSignals(q: Queryable, f: SignalFilter): Promise<Signal[]> {
  const rows = await findSignals(q, `($1::text IS NULL OR s.source = $1) AND ($2::text IS NULL OR s.instrument = $2) AND ($3::text IS NULL OR s.direction = $3)
    AND ($4::text IS NULL OR s.status = $4)
    AND ($5::uuid IS NULL OR (s.signalled_at, s.id) < (SELECT signalled_at, id FROM signals WHERE id = $5))
    ORDER BY s.signalled_at DESC, s.id DESC LIMIT $6`,
  [f.source ?? null, f.instrument ?? null, f.direction ?? null, f.status ?? null, f.before ?? null, f.limit]);
  return rows.map(toSignal);
}

export async function signalHistory(q: Queryable, id: string): Promise<SignalEvent[]> {
  const { rows } = await q.query<SignalEvent>(
    `SELECT v.id::text, v.event_type AS type, v.payload, e.body AS text, v.created_at AS "createdAt"
     FROM signal_events v LEFT JOIN source_events e ON e.id = v.source_event_id WHERE v.signal_id = $1 ORDER BY v.id`, [id]);
  return rows;
}

export async function listMessages(q: Queryable, limit: number): Promise<Message[]> {
  const { rows } = await q.query<Message>(
    `SELECT e.id, e.source, e.raw->>'channel' AS channel, e.raw->'media'->>'type' AS media, coalesce(e.body, '') AS text, e.occurred_at AS "occurredAt", e.revision, x.extractor, x.events,
       EXISTS (SELECT 1 FROM media_assets m WHERE m.source_event_id = e.id) AS picture, x.details->'chart' AS chart
     FROM source_events e LEFT JOIN extractions x ON x.source_event_id = e.id ORDER BY e.seq DESC LIMIT $1`, [limit]);
  return rows;
}

export async function listApprovals(q: Queryable): Promise<Approval[]> {
  const { rows } = await q.query<{ id: string; kind: Approval['kind']; signal_id: string | null; candidate_ids: string[]; proposed: ExtractedEvent; reasons: Reason[]; requested_at: Date; source: Source; channel: string | null; body: string | null; picture_of: string | null }>(
    `SELECT a.id, a.kind, a.signal_id, a.candidate_ids, a.proposed, a.reasons, a.requested_at, e.source, e.raw->>'channel' AS channel, e.body,
       (SELECT m.source_event_id FROM media_assets m WHERE m.source_event_id = e.id LIMIT 1) AS picture_of
     FROM approvals a JOIN source_events e ON e.id = a.source_event_id WHERE a.decision IS NULL ORDER BY a.requested_at DESC`);
  const ids = rows.flatMap((r) => [...(r.signal_id ? [r.signal_id] : []), ...r.candidate_ids]);
  const signals = new Map((await findSignals(q, 's.id = ANY($1)', [ids])).map((s) => [s.id, toSignal(s)]));
  return rows.map((r) => {
    const signal = r.signal_id ? signals.get(r.signal_id)! : null;
    return {
      id: r.id, kind: r.kind, source: r.source, channel: r.channel, text: r.body ?? '', pictureOf: r.picture_of, requestedAt: r.requested_at.toISOString(),
      reasons: signal?.reasons ?? r.reasons, signal, update: r.kind === 'UPDATE' ? r.proposed : null,
      candidates: r.candidate_ids.map((id) => signals.get(id)!).filter((s) => OPEN.includes(s.status)),
    };
  });
}

export async function loadPicture(q: Queryable, messageId: string): Promise<{ bytes: Buffer; type: PictureType } | null> {
  return (await q.query<{ bytes: Buffer; type: PictureType }>('SELECT bytes, mime_type AS type FROM media_assets WHERE source_event_id = $1 LIMIT 1', [messageId])).rows[0] ?? null;
}

export const levelsOf = (s: SignalLevels): SignalLevels => ({
  instrument: s.instrument, direction: s.direction, entryType: s.entryType, entryMin: s.entryMin, entryMax: s.entryMax, stopLoss: s.stopLoss, takeProfit: s.takeProfit,
});
