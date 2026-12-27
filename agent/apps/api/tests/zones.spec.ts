import { findZones, type Candle } from '@agent/shared';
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
