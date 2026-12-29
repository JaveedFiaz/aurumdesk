import { z } from 'zod';

export * from './chart-geometry.js';
export * from './chart-reader.js';
export * from './paper.js';
export * from './risk.js';
export * from './signals.js';
export * from './zones.js';

/** Modes the running system can be in. LIVE is deliberately not a member. */
export const TRADING_MODES = ['MONITORING', 'DEMO_AUTO'] as const;
export type TradingMode = (typeof TRADING_MODES)[number];

export const ROLES = ['OWNER', 'TRADER', 'VIEWER'] as const;
export type Role = (typeof ROLES)[number];

export const LOG_LEVELS = ['INFO', 'WARN', 'ERROR'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const LOG_CATEGORIES = [
  'SYSTEM', 'SECURITY', 'SETTINGS', 'CONTROL', 'SOURCE', 'AI', 'SIGNAL', 'RISK', 'EXECUTION', 'BROKER',
] as const;
export type LogCategory = (typeof LOG_CATEGORIES)[number];

const pct = (max: number) => z.number().positive().max(max);

/** A price distance for each symbol. */
const distances = z
  .record(z.string().regex(/^[A-Z0-9._#-]{2,32}$/, 'Use a symbol such as XAUUSD'), z.number().positive().finite())
  .refine((o) => Object.keys(o).length <= 100, 'At most 100 markets')
  // One fixed order, because the database does not keep it.
  .transform((o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1))));

/** Risk limits. Percentages are of account equity (0.25 means 0.25%). */
export const riskConfigSchema = z
  .object({
    riskPerTradePct: pct(2),
    maxDailyLossPct: pct(10),
    maxOpenTrades: z.number().int().min(1).max(20),
    maxCombinedRiskPct: pct(10),
    /** After this many losing trades in one trading day, no new trade opens until the next day. */
    maxLosingTrades: z.number().int().min(1).max(20).default(2),
    /** The owner's stop for an instrument, as a price distance from the entry. It replaces the stop in the signal. */
    stopDistances: distances,
    /** Profit, as a price distance from the entry, at which the stop moves to the entry. */
    breakevenDistances: distances,
    /** The owner's trade size for an instrument, in lots. It replaces `riskPerTradePct`. All other limits still apply. */
    fixedLots: distances.refine((o) => Object.values(o).every((v) => v <= 10), 'At most 10 lots').default({}),
    /** How far the price may have moved past the entry of a "buy now" signal, as a percentage of the stop distance. */
    maxEntryDriftPctOfStop: pct(100),
    /** Market value of all trades together, as a multiple of equity. */
    maxLeverage: z.number().min(1).max(100),
    /** Hour at which a new trading day starts. */
    dailyResetHourUtc: z.number().int().min(0).max(23),
    /** Maximum spread as a percentage of the entry-to-stop distance. */
    maxSpreadPctOfStop: pct(100),
    /** A signal to enter at market is too old after this. */
    marketSignalMinutes: z.number().int().min(1).max(240),
    /** A limit or stop order signal is too old after this. */
    pendingSignalHours: z.number().int().min(1).max(168),
    /** A plan from Telegram enters only after the price reached its area, a candle closed back out of it and the price returned. */
    telegramRetest: z.boolean().default(true),
    /** Such a plan enters at the candle's close already, without the return, whatever the message says about a retest. */
    telegramCloseOnly: z.boolean().default(false),
    /** Pictures the owner sends to the bot in a private chat wait for the retest without asking, when everything on them was read clearly. */
    ownPictures: z.boolean().default(false),
    /** Broker symbols that must never be traded. */
    blockedInstruments: z
      .array(z.string().trim().toUpperCase().regex(/^[A-Z0-9._#-]{2,32}$/, 'Use broker symbols such as XAUUSD'))
      .max(500)
      .transform((a) => [...new Set(a)]),
  })
  .strict()
  .refine((r) => r.maxCombinedRiskPct >= r.riskPerTradePct, {
    path: ['maxCombinedRiskPct'],
    message: 'Combined risk cannot be lower than the risk of one trade',
  })
  .refine((r) => r.maxDailyLossPct >= r.riskPerTradePct, {
    path: ['maxDailyLossPct'],
    message: 'Daily loss limit cannot be lower than the risk of one trade',
  });
export type RiskConfig = z.infer<typeof riskConfigSchema>;

export const DEFAULT_RISK: RiskConfig = {
  riskPerTradePct: 0.25,
  maxDailyLossPct: 1,
  maxOpenTrades: 2,
  maxCombinedRiskPct: 0.5,
  maxLosingTrades: 2,
  stopDistances: { XAUUSD: 9, BTCUSD: 350 },
  breakevenDistances: { XAUUSD: 10, BTCUSD: 500 },
  fixedLots: {},
  maxSpreadPctOfStop: 20,
  maxEntryDriftPctOfStop: 25,
  maxLeverage: 10,
  dailyResetHourUtc: 0,
  marketSignalMinutes: 15,
  pendingSignalHours: 24,
  telegramRetest: true,
  telegramCloseOnly: false,
  ownPictures: false,
  blockedInstruments: [],
};

export interface Controls {
  /** Sources are being read. */
  monitoringEnabled: boolean;
  /** New orders may be opened. Never affects management of open positions. */
  newTradingEnabled: boolean;
  /** Latched: must be released explicitly by the owner. */
  emergencyStop: boolean;
  /** Set after the daily loss limit: new trading stays off, and can be unlocked from this time. Null when not locked. */
  dailyLockUntil: string | null;
}

export interface SystemSettings {
  mode: TradingMode;
  /** Paper trades are also placed on the owner's Exness demo account. */
  demoOrders: boolean;
  controls: Controls;
  risk: RiskConfig;
  updatedAt: string;
}

export type ComponentState = 'UP' | 'DOWN' | 'NOT_CONFIGURED' | 'PAUSED';
export interface ComponentStatus {
  id: string;
  label: string;
  state: ComponentState;
  detail: string;
}

export interface LogEntry {
  id: string;
  level: LogLevel;
  category: LogCategory;
  event: string;
  message: string;
  actor: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

/** null always means "no data yet". The UI must never turn it into 0. */
export interface Overview {
  account: {
    environment: 'PAPER' | 'DEMO' | null;
    currency: string | null;
    balance: number | null;
    equity: number | null;
    freeMargin: number | null;
    dailyPnl: number | null;
  };
  trades: { total: number; winning: number; losing: number; openPositions: number; /** Losing trades of this trading day. */ losingToday: number };
  /** Real signals received. Test messages are not counted. */
  signals: { total: number; blocked: number };
  openApprovals: number;
  settings: SystemSettings;
  components: ComponentStatus[];
  recent: LogEntry[];
  /** Where your phone opens the agent. Null while phone access is off. */
  phoneUrl: string | null;
  /** Runs on a hosting service, not on the owner's PC. */
  hosted: boolean;
}

/** A paper or demo trade, as stored. Prices and results come only from the engine that executed it. */
export interface Position {
  id: string;
  environment: 'PAPER' | 'DEMO';
  /** The broker's symbol, for example XAUUSDm. */
  symbol: string;
  /** The everyday name, for example XAUUSD. */
  name: string | null;
  /** Traded at estimated Exness prices, without the owner's PC. */
  estimated: boolean;
  direction: 'BUY' | 'SELL';
  volumeOpened: number;
  volumeOpen: number;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number[];
  realizedPnl: number;
  /** What it could be closed at now, and the result of the open part at that price. Null without a current price. */
  price: number | null;
  openPnl: number | null;
  /** Why the last part was closed. */
  closeReason: string | null;
  /** Where the signal came from. */
  source: string | null;
  openedAt: string;
  closedAt: string | null;
}
/** Sent while trades are open. `price` and `openPnl` for each open position by id. */
export interface LiveFigures { account: Overview['account']; positions: Record<string, { price: number | null; openPnl: number | null }> }

export const MARKET_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const;
export type MarketInterval = (typeof MARKET_INTERVALS)[number];
/** Open time (ms), open, high, low, close, volume. */
export type Candle = [number, number, number, number, number, number];
export interface Market {
  id: string;
  name: string;
  /** The signal instrument this market stands for. */
  instrument: string;
  /** False when the price is only close to the instrument's, as with a gold token. */
  exact: boolean;
  candles: Candle[];
  /** Add this to the candles for the estimated Exness price. */
  shift?: number;
}
/** `EXNESS`: the owner's MetaTrader 5. `BINANCE`: public prices for watching while that is off, never used for a trade. */
export interface MarketView { source: 'EXNESS' | 'BINANCE'; interval: MarketInterval; markets: Market[] }

/** Paper trading without the owner's PC: public prices, corrected by the difference to the Exness price the owner reads in the app. */
export interface EstimateView {
  enabled: boolean;
  /** Real Exness prices arrive, so no new trade uses an estimate. */
  exness: boolean;
  /** An account must be started first. */
  needsBalance: boolean;
  markets: {
    instrument: string; name: string; source: string;
    state: 'OK' | 'CHECK' | 'CLOSED' | 'WAIT' | 'DOWN';
    detail: string;
    bid: number | null; ask: number | null;
    check: { bid: number; ask: number; difference: number; unsure: number; at: string; /** How much the difference changed since the comparison before. */ moved: { by: number; hours: number } | null } | null;
  }[];
}
export const priceCheckSchema = z.object({ instrument: z.string().max(16), bid: z.number().positive().finite(), ask: z.number().positive().finite() }).strict()
  .refine((c) => c.ask >= c.bid, { path: ['ask'], message: 'The buy price cannot be lower than the sell price' });
export const estimateSwitchSchema = z.object({ enabled: z.boolean(), balance: z.number().min(10).max(10_000_000).optional() }).strict();

export interface SessionUser {
  id: string;
  username: string;
  role: Role;
}

export const credentialsSchema = z
  .object({
    username: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9._-]+$/, 'Letters, numbers, dot, dash or underscore only'),
    password: z.string().min(12, 'Use at least 12 characters').max(200),
  })
  .strict();

export type RealtimeEvent =
  | { type: 'settings'; payload: SystemSettings }
  | { type: 'log'; payload: LogEntry }
  /** Signals, messages or approvals changed: read them again. */
  | { type: 'signals' }
  /** An order, position or replay changed: read them again. */
  | { type: 'trades' }
  | { type: 'figures'; payload: LiveFigures }
  /** The state of a signal source changed: read it again. */
  | { type: 'sources' }
  /** For the worker: the Telegram settings changed. */
  | { type: 'telegram' }
  /** Something about the YouTube channel changed that its watcher must know. */
  | { type: 'youtube' };

export interface TelegramChat {
  id: string;
  type: 'CHANNEL' | 'PRIVATE' | 'GROUP';
  title: string;
  status: 'NEW' | 'ALLOWED' | 'BLOCKED';
  canRead: boolean;
  lastMessageAt: string | null;
}
export interface TelegramSource {
  status: 'NOT_CONFIGURED' | 'CONNECTED' | 'DISCONNECTED' | 'PAUSED';
  detail: string;
  bot: string | null;
  paused: boolean;
  lastEventAt: string | null;
  chats: TelegramChat[];
}
export interface AccountChat { id: string; type: 'CHANNEL' | 'PRIVATE' | 'GROUP'; title: string }
/** Reading with the owner's own Telegram account. */
export interface TelegramAccount {
  status: TelegramSource['status'];
  detail: string;
  name: string | null;
  chat: AccountChat | null;
  paused: boolean;
  lastEventAt: string | null;
  /** What a sign-in in progress is waiting for. */
  step: { need: 'CODE' | 'PASSWORD'; sentTo: string } | null;
}
export interface SourceCheck { ok: boolean; text: string }

export interface StreamChannel {
  id: string;
  title: string;
  live: { videoId: string; title: string; since: string } | null;
  /** While this channel is live, no new trade comes from Telegram. */
  leads: boolean;
  /** Used when neither the speech nor the chart names a market. */
  market: string | null;
  /** Trade without asking when the words and the drawn box agree. */
  auto: boolean;
}
export interface YouTubeSource {
  status: 'NOT_CONFIGURED' | 'CONNECTED' | 'DISCONNECTED' | 'PAUSED';
  detail: string;
  hasKey: boolean;
  channels: StreamChannel[];
}
/** What the agent made of one picture or passage of a stream. */
export interface StreamAnswer { state: 'NOTHING' | 'BUSY' | 'DRAWN' | 'WAITING' | 'KNOWN' | 'UNREADABLE' | 'SIGNAL'; text: string }
