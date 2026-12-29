import { z } from 'zod';

export const SOURCES = ['TELEGRAM', 'YOUTUBE', 'WHATSAPP', 'REPLAY'] as const;
export type Source = (typeof SOURCES)[number];

export const EVENT_TYPES = [
  'NEW_TRADE', 'ENTRY_UPDATE', 'SL_UPDATE', 'TP_UPDATE', 'PARTIAL_CLOSE', 'CLOSE_TRADE', 'CANCEL_SIGNAL', 'COMMENTARY', 'UNKNOWN',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const SIGNAL_STATUSES = ['PENDING', 'NEEDS_APPROVAL', 'APPROVED', 'REJECTED', 'EXECUTED', 'CANCELLED', 'EXPIRED', 'CLOSED'] as const;
export type SignalStatus = (typeof SIGNAL_STATUSES)[number];

const price = z.number().positive().finite();

/** Everything one instruction says. null always means "not stated": nothing is ever filled in by guessing. */
export const extractedEventSchema = z.object({
  event_type: z.enum(EVENT_TYPES),
  instrument: z.string().nullable(),
  direction: z.enum(['BUY', 'SELL']).nullable(),
  entry: z.object({ type: z.enum(['MARKET', 'LIMIT', 'STOP']), min: price.nullable(), max: price.nullable() }).strict().nullable(),
  stop_loss: price.nullable(),
  stop_to_breakeven: z.boolean(),
  take_profit: z.array(price),
  /** Set when the message reports that a target was reached. */
  target_reached: z.number().int().positive().nullable(),
  close_percent: z.number().positive().max(100).nullable(),
  timeframe: z.string().nullable(),
  /** Certainty about the reading. Not a chance of winning. */
  extraction_confidence: z.number().min(0).max(1),
  /** Plain sentences saying what a person must decide. Any entry stops automatic handling. */
  ambiguities: z.array(z.string()),
}).strict();
export type ExtractedEvent = z.infer<typeof extractedEventSchema>;

export const extractionSchema = z.object({ events: z.array(extractedEventSchema).min(1).max(10) }).strict();

/** A long or short box drawn on a chart. */
export interface ChartPlan {
  direction: 'BUY' | 'SELL';
  entry: number;
  stop: number;
  target: number;
  /** Prices without a printed label. They were measured from the drawing, so they are approximate. */
  measured: ('entry' | 'stop' | 'target')[];
  /** Lines drawn across the profit side, often a first target. Always measured. */
  lines: number[];
}
export interface ChartReading {
  instrument: string | null;
  timeframe: string | null;
  /** The market price when the picture was made. */
  price: number | null;
  /** Everything written on the chart. */
  text: string[];
  plans: ChartPlan[];
  /** Why no trade could be read, or null. */
  problem: string | null;
}

/**
 * REJECT: cannot be traded. FIX: cannot be approved until corrected.
 * CONFIRM: a person may accept it as it is. NOTE: information only.
 */
export interface Reason { level: 'REJECT' | 'FIX' | 'CONFIRM' | 'NOTE'; code: string; message: string }

export interface SignalLevels {
  instrument: string | null;
  direction: 'BUY' | 'SELL' | null;
  entryType: 'MARKET' | 'LIMIT' | 'STOP' | null;
  entryMin: number | null;
  entryMax: number | null;
  stopLoss: number | null;
  takeProfit: number[];
}

export interface Signal extends SignalLevels {
  id: string;
  version: number;
  source: Source;
  /** Name of the channel or chat it came from. */
  channel: string | null;
  timeframe: string | null;
  confidence: number;
  status: SignalStatus;
  /** A candle must close beyond the entry first. The trade opens when the price comes back to it. */
  retest: boolean;
  /** With `retest`: the trade opens at that candle's close, without the return. */
  closeOnly: boolean;
  reasons: Reason[];
  signalledAt: string;
  expiresAt: string | null;
  text: string;
  /** The message whose picture this was read from, if any. */
  pictureOf: string | null;
  extractor: string;
}

export interface SignalEvent { id: string; type: string; payload: Record<string, unknown>; text: string | null; createdAt: string }

export interface Message {
  id: string;
  source: Source;
  channel: string | null;
  /** Kind of attachment, such as "photo". */
  media: string | null;
  picture: boolean;
  chart: ChartReading | null;
  text: string;
  occurredAt: string;
  revision: number;
  extractor: string | null;
  events: ExtractedEvent[] | null;
}

export interface Approval {
  id: string;
  kind: 'NEW_TRADE' | 'UPDATE';
  source: Source;
  channel: string | null;
  text: string;
  pictureOf: string | null;
  reasons: Reason[];
  requestedAt: string;
  /** NEW_TRADE: the signal to approve. */
  signal: Signal | null;
  /** UPDATE: the instruction, and the open signals it might belong to. */
  update: ExtractedEvent | null;
  candidates: Signal[];
}

const nullablePrice = price.nullable();
export const signalEditSchema = z.object({
  instrument: z.string().trim().toUpperCase().regex(/^[A-Z0-9._#-]{2,32}$/, 'Use a symbol such as XAUUSD'),
  direction: z.enum(['BUY', 'SELL']),
  entryType: z.enum(['MARKET', 'LIMIT', 'STOP']),
  entryMin: nullablePrice,
  entryMax: nullablePrice,
  stopLoss: nullablePrice,
  takeProfit: z.array(price).max(10),
}).strict();
export type SignalEdit = z.infer<typeof signalEditSchema>;

export const AI_MODELS = [
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6 (most careful)' },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6 (half the price)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest)' },
] as const;
export type AiModel = (typeof AI_MODELS)[number]['id'];

export interface AiSettings { enabled: boolean; model: AiModel; hasKey: boolean }

export const aiUpdateSchema = z.object({
  enabled: z.boolean(),
  model: z.enum(AI_MODELS.map((m) => m.id) as [AiModel, ...AiModel[]]),
  /** Left out: keep the saved key. null: delete it. */
  apiKey: z.string().trim().min(20, 'That does not look like an API key').max(300).nullable().optional(),
}).strict();
