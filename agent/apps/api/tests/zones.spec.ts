import { findZones, planOf, type Candle } from '@agent/shared';
import { describe, expect, it } from 'vitest';

/** Candles that follow these closing prices, one a minute. */
const walk = (points: number[]) => points.flatMap((p, n): number[] => (n ? Array.from({ length: 10 }, (_, k) => points[n - 1]! + ((p - points[n - 1]!) * (k + 1)) / 10) : [p]))
  .map((c, i, all): Candle => { const o = all[i - 1] ?? c; return [i * 60_000, o, Math.max(o, c) + 0.2, Math.min(o, c) - 0.2, c, 1]; });

describe('buy and sell areas', () => {
  it('stand where the price turned, on the right side of it', () => {
    const z = findZones(walk([105, 100, 110, 100.2, 110.1, 105]));
    const buy = z.find((x) => x.side === 'BUY')!, sell = z.find((x) => x.side === 'SELL')!;
    expect(buy).toMatchObject({ touches: 2 });
    expect(buy.low).toBeCloseTo(99.8);
    expect(buy.high).toBeLessThan(103);
    expect(sell.touches).toBe(2);
    expect(sell.high).toBeCloseTo(110.3);
  });
  it('end when a candle closes through them', () => {
    expect(findZones(walk([105, 100, 110, 100.2, 104, 95])).filter((x) => x.side === 'BUY')).toEqual([]);
  });
  it('need enough moving candles', () => {
    expect(findZones(walk([100]))).toEqual([]);
    expect(findZones(Array.from({ length: 50 }, (_, i): Candle => [i, 5, 5, 5, 5, 0]))).toEqual([]);
  });
});

describe('the plan of a market', () => {
  /** Candles of each length that all swing between the same two prices. */
  const swing = (step: number) => Array.from({ length: 240 }, (_, i): Candle => {
    const at = (k: number) => 100 + 10 * Math.sin(k / 6), [o, c] = [at(i - 1), at(i)];
    return [i * step, o, Math.max(o, c) + 0.2, Math.min(o, c) - 0.2, c, 1];
  });
  const sets = { '15m': swing(900_000), '1h': swing(3_600_000), '4h': swing(14_400_000) };
  const plan = planOf({ id: 'X', name: 'X', instrument: 'X', exact: true }, sets);
  it('joins the same area of several candle lengths', () => {
    const buy = plan.areas.find((z) => z.side === 'BUY')!, sell = plan.areas.find((z) => z.side === 'SELL')!;
    expect(new Set(buy.lengths)).toEqual(new Set(['15m', '1h', '4h']));
    expect(buy.high).toBeLessThan(plan.price);
    expect(sell.low).toBeGreaterThan(plan.price);
    expect(buy.touches).toBeGreaterThan(2);
  });
  it('puts the stop beyond the area and the target at the next one', () => {
    const buy = plan.areas.find((z) => z.side === 'BUY')!, sell = plan.areas.find((z) => z.side === 'SELL')!;
    expect(buy.stop).toBeLessThan(buy.low);
    expect(buy.target).toBe(sell.low);
    expect(buy.ratio).toBeCloseTo((sell.low - buy.high) / (buy.high - buy.stop));
  });
});
