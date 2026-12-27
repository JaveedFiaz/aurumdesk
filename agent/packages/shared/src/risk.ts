import type { SignalLevels } from './signals.js';

/** How a broker trades one instrument. `tickValue` is the money one lot gains per tick, in the account's currency. */
export interface ContractSpec { tickSize: number; tickValue: number; minLot: number; maxLot: number | null; lotStep: number }

/** Only for the size calculator while no account is connected. Trades use the broker's own values. */
export const USUAL_CONTRACTS: Record<string, ContractSpec & { size: string }> = {
  XAUUSD: { tickSize: 0.01, tickValue: 1, minLot: 0.01, maxLot: null, lotStep: 0.01, size: '1 lot is 100 ounces' },
  BTCUSD: { tickSize: 0.01, tickValue: 0.01, minLot: 0.01, maxLot: null, lotStep: 0.01, size: '1 lot is 1 bitcoin' },
};

/** Removes the noise of binary fractions, such as 0.30000000000000004. */
export const tidy = (n: number) => Number(n.toPrecision(12));

/** The end of the entry range that gives the worst price, or that an order at that price meets first. */
export function entryPrice(s: Pick<SignalLevels, 'direction' | 'entryType' | 'entryMin' | 'entryMax'>): number | null {
  if (s.entryMin === null || s.entryMax === null || !s.direction) return null;
  return (s.direction === 'BUY') !== (s.entryType === 'STOP') ? s.entryMax : s.entryMin;
}

/** The size the owner fixed for this instrument, or null. */
export const fixedLots = (instrument: string | null, lots: Record<string, number>): number | null => (instrument && Object.hasOwn(lots, instrument) ? lots[instrument]! : null);

export interface StopPlan {
  /** Distance from the entry, or null when neither a rule nor prices give one. */
  distance: number | null;
  /** The price for this entry. Null when the entry price is not known yet. */
  stop: number | null;
  /** True: the owner's own distance. False: the stop from the signal. */
  own: boolean;
}
/** The stop a trade would get. The owner's distance replaces the signal's stop, which itself stays unchanged in the signal. */
export function stopPlan(s: SignalLevels, distances: Record<string, number>, entry = entryPrice(s)): StopPlan {
  const own = s.instrument && Object.hasOwn(distances, s.instrument) ? distances[s.instrument]! : null;
  if (own === null) return { own: false, stop: s.stopLoss, distance: entry === null || s.stopLoss === null ? null : tidy(Math.abs(entry - s.stopLoss)) };
  return { own: true, distance: own, stop: entry === null || !s.direction ? null : tidy(entry + (s.direction === 'BUY' ? -own : own)) };
}

/**
 * The entry price, once a trade has been far enough in profit to move its stop there. Null when the stop stays.
 * `price` is what the position could be closed at now: the bid for a buy, the ask for a sell.
 * A stop that already protects the entry or more is never moved back.
 */
export function breakevenStop(p: { instrument: string; direction: 'BUY' | 'SELL'; entry: number; stop: number | null; price: number }, distances: Record<string, number>): number | null {
  const after = Object.hasOwn(distances, p.instrument) ? distances[p.instrument]! : null;
  const sign = p.direction === 'BUY' ? 1 : -1;
  if (after === null || !(tidy((p.price - p.entry) * sign) >= after)) return null;
  return p.stop !== null && (p.stop - p.entry) * sign >= 0 ? null : p.entry;
}

/** Distance to the nearest take profit. */
export const targetDistance = (entry: number, targets: number[]): number | null => (targets.length ? tidy(Math.min(...targets.map((t) => Math.abs(t - entry)))) : null);

export interface PositionSize {
  /** Lots, rounded down. 0 when even the smallest trade would risk more than the budget. */
  volume: number;
  /** Money lost at the stop with that volume, costs included. */
  risk: number;
  /** Money lost at the stop with the smallest trade the broker allows. */
  smallestRisk: number;
}
/** Largest position that loses no more than `budget` at its stop. */
export function sizePosition(o: { budget: number; distance: number; spec: ContractSpec; commissionPerLot?: number; slippage?: number; maxVolume?: number }): PositionSize {
  const { spec } = o;
  const perLot = ((o.distance + (o.slippage ?? 0)) / spec.tickSize) * spec.tickValue + (o.commissionPerLot ?? 0);
  const valid = [o.budget, perLot, spec.lotStep, spec.minLot].every(Number.isFinite) && perLot > 0 && spec.lotStep > 0 && spec.minLot > 0;
  if (!valid) return { volume: 0, risk: 0, smallestRisk: NaN };
  const most = Math.min(o.budget / perLot, spec.maxLot ?? Infinity, o.maxVolume ?? Infinity);
  const volume = tidy(Math.floor(most / spec.lotStep + 1e-9) * spec.lotStep);
  const enough = volume >= spec.minLot;
  return { volume: enough ? volume : 0, risk: enough ? tidy(volume * perLot) : 0, smallestRisk: tidy(spec.minLot * perLot) };
}
