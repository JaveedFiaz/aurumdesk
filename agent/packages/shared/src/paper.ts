import { z } from 'zod';

/** What a paper trade costs besides the spread, which always comes from the live price. */
export const paperCostsSchema = z.object({
  /** Opening and closing one lot. */
  commissionPerLot: z.number().min(0).max(200),
  /** How much worse than the price a market fill is, as a percentage of the spread. */
  slippagePct: z.number().min(0).max(500),
  chargeSwap: z.boolean(),
}).strict();
export type PaperCosts = z.infer<typeof paperCostsSchema>;

export const paperRestartSchema = z.object({ balance: z.number().min(10, 'Use at least 10').max(10_000_000) }).strict();

export interface PaperPerformance {
  trades: number;
  winning: number;
  losing: number;
  /** All money figures are after commission and swap. */
  net: number;
  averageWin: number | null;
  averageLoss: number | null;
  /** Money won for each unit lost. Null without a loss. */
  profitFactor: number | null;
  /** The largest fall of the balance from an earlier high. */
  maxDrawdown: number;
  maxDrawdownPct: number;
  /** Average result as a multiple of the money risked. */
  averageR: number | null;
  averageHours: number | null;
  commission: number;
  swap: number;
  markets: { name: string; trades: number; winning: number; net: number }[];
}
export interface PaperView {
  account: { currency: string; startBalance: number; leverage: number; startedAt: string; costs: PaperCosts } | null;
  performance: PaperPerformance;
  /** Earlier paper accounts whose trades are kept but not counted. */
  earlier: number;
}

export interface WaitingOrder {
  id: string;
  symbol: string;
  name: string | null;
  direction: 'BUY' | 'SELL';
  type: 'LIMIT' | 'STOP';
  volume: number;
  price: number;
  stopLoss: number;
  takeProfit: number[];
  createdAt: string;
  expiresAt: string | null;
  /** The price it would fill at now. Null without a current price. */
  market: number | null;
}

/** The agent's connection to the Exness prices in MetaTrader 5. */
export interface ExnessLink {
  state: 'OFF' | 'LIVE' | 'PROBLEM';
  detail: string;
  server: string | null;
  currency: string | null;
  leverage: number | null;
  balance: number | null;
  instruments: number;
  /** `problem`: why orders cannot be placed on the demo account now, or null. */
  demo: { problem: string | null; equity: number | null };
}

export interface ReplayStep { at: string; text: string }
export interface ReplayResult {
  outcome: 'TRADED' | 'NOT_FILLED' | 'BLOCKED';
  steps: ReplayStep[];
  volume: number | null;
  net: number | null;
  /** The trade was still open where the price history ends, so `net` is what it was worth then. */
  open: boolean;
}
export interface Replay {
  id: string;
  signalId: string;
  instrument: string | null;
  direction: 'BUY' | 'SELL' | null;
  from: string;
  status: 'WAITING' | 'DONE' | 'FAILED';
  result: ReplayResult | null;
  error: string | null;
  currency: string | null;
}
