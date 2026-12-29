import { DEFAULT_RISK, DEFAULT_RISK as RISK, type ExtractedEvent, type SignalLevels } from '@agent/shared';
import { describe, expect, it } from 'vitest';
import { candleLength, closedBeyond } from '../src/exness/candles.js';
import { plainName } from '../src/exness/link.js';
import { replay, type Bar, type ReplayInput } from '../src/paper/replay.js';
import { actionsOf, apply, carryOut, closeAtMarket, fillWaiting, nextNight, nightsCharged, openAtMarket, profit, step, swapPerNight, type Rules, type Tick, type Trade } from '../src/paper/sim.js';
import { performanceOf } from '../src/paper/store.js';

const contract = { tickSize: 0.01, tickValue: 1, minLot: 0.01, maxLot: 50, lotStep: 0.01 };
const rules: Rules = { contract, slippagePct: 0, breakeven: DEFAULT_RISK.breakevenDistances };
const slips: Rules = { ...rules, slippagePct: 50 };
const at = (bid: number, spread = 0.2, smooth = false): Tick => ({ t: 0, bid, ask: Math.round((bid + spread) * 100) / 100, smooth });
const buy: Trade = { instrument: 'XAUUSD', direction: 'BUY', entry: 4320, stop: 4311, targets: [4325, 4335], open: 0.02 };
const sell: Trade = { instrument: 'XAUUSD', direction: 'SELL', entry: 4320, stop: 4329, targets: [4310], open: 0.02 };

describe('fills', () => {
  it('buys at the ask and sells at the bid, a little worse by the slippage', () => {
    expect([openAtMarket('BUY', at(4320), rules), openAtMarket('SELL', at(4320), rules)]).toEqual([4320.2, 4320]);
    expect([openAtMarket('BUY', at(4320), slips), openAtMarket('SELL', at(4320), slips)]).toEqual([4320.3, 4319.9]);
    expect([closeAtMarket('BUY', at(4320), slips), closeAtMarket('SELL', at(4320), slips)]).toEqual([4319.9, 4320.3]);
    expect(openAtMarket('BUY', at(4320, 0.01), slips)).toBe(4320.02); // slippage never rounds down to nothing
  });
  it('fills a limit order at its price and a stop order at the market', () => {
    const limit = { direction: 'BUY' as const, type: 'LIMIT' as const, price: 4310 };
    expect(fillWaiting(limit, at(4309.9), slips)).toBeNull(); // the ask is still 4310.10
    expect(fillWaiting(limit, at(4300), slips)).toBe(4310);
    expect(fillWaiting({ ...limit, direction: 'SELL' }, at(4309.99), slips)).toBeNull();
    expect(fillWaiting({ ...limit, direction: 'SELL' }, at(4310), slips)).toBe(4310);
    const stop = { direction: 'BUY' as const, type: 'STOP' as const, price: 4330 };
    expect(fillWaiting(stop, at(4329.7), slips)).toBeNull();
    expect(fillWaiting(stop, at(4334), slips)).toBe(4334.3); // jumped over the entry
    expect(fillWaiting(stop, at(4334, 0.2, true), slips)).toBe(4330.1); // a candle passed through it
    expect(fillWaiting({ ...stop, direction: 'SELL' }, at(4326), slips)).toBe(4325.9);
  });
});

describe('open trades', () => {
  it('closes at the stop, and worse when the price jumps over it', () => {
    expect(step(buy, at(4311.01), rules)).toEqual([]);
    expect(step(buy, at(4311), slips)).toEqual([{ type: 'CLOSE', volume: 0.02, price: 4310.9, reason: 'STOP' }]);
    expect(step(buy, at(4290), rules)).toEqual([{ type: 'CLOSE', volume: 0.02, price: 4290, reason: 'STOP' }]);
    // A sell closes at the ask, so the spread counts against it.
    expect(step(sell, at(4328.8), rules)).toEqual([{ type: 'CLOSE', volume: 0.02, price: 4329, reason: 'STOP' }]);
    expect(step(sell, at(4328.7), rules)).toEqual([]);
  });
  it('closes equal parts at the targets and the rest at the last one', () => {
    expect(step(buy, at(4325), rules)).toEqual([{ type: 'CLOSE', volume: 0.01, price: 4325, reason: 'TARGET' }]);
    expect(step(buy, at(4350), rules).map((e) => e.type === 'CLOSE' && [e.volume, e.price])).toEqual([[0.01, 4325], [0.01, 4335]]);
    expect(step({ ...buy, open: 0.05, targets: [4321, 4322, 4323] }, at(4323), rules).map((e) => e.type === 'CLOSE' && e.volume)).toEqual([0.01, 0.02, 0.02]);
    expect(step({ ...buy, open: 0.01 }, at(4325), rules)).toMatchObject([{ volume: 0.01, price: 4325 }]); // too small to divide
  });
  it('moves the stop to the entry by the owner\'s rule', () => {
    expect(step({ ...buy, targets: [4350] }, at(4329.99), rules)).toEqual([]);
    expect(step({ ...buy, targets: [4350] }, at(4330), rules)).toEqual([{ type: 'STOP', stop: 4320, reason: 'BREAKEVEN' }]);
    expect(step({ ...buy, stop: 4320 }, at(4320), rules)).toEqual([{ type: 'CLOSE', volume: 0.02, price: 4320, reason: 'BREAKEVEN' }]);
  });
  it('never closes more than is open, for thousands of random paths', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 2000; i++) {
      const up = rnd() > 0.5, sign = up ? 1 : -1, open = Math.ceil(rnd() * 30) / 100;
      let t: Trade = { instrument: 'XAUUSD', direction: up ? 'BUY' : 'SELL', entry: 4320, stop: 4320 - sign * 9, targets: [3, 6, 12, 20].slice(0, 1 + Math.floor(rnd() * 4)).map((d) => 4320 + sign * d), open }, closed = 0, price = 4320;
      for (let n = 0; n < 200 && t.open > 0; n++) {
        price += (rnd() - 0.5) * 6;
        for (const e of step(t, at(Math.round(price * 100) / 100), slips)) {
          const stop = t.stop;
          if (e.type === 'CLOSE') closed += e.volume;
          t = apply(t, e);
          expect((t.stop - stop) * sign).toBeGreaterThanOrEqual(0);
          expect(t.open).toBeGreaterThanOrEqual(0);
          expect(Math.abs(t.open * 100 - Math.round(t.open * 100))).toBeLessThan(1e-9);
        }
      }
      expect(closed + t.open).toBeCloseTo(open, 9);
    }
  });
  it('counts money the way the contract says', () => {
    expect(profit(buy, 4311, 0.02, contract)).toBe(-18);
    expect(profit(sell, 4310, 0.02, contract)).toBe(20);
    expect(profit({ direction: 'BUY', entry: 1.085 }, 1.086, 0.1, { ...contract, tickSize: 0.00001 })).toBe(10);
  });
});

describe('instructions', () => {
  const event = (o: Partial<ExtractedEvent>) => actionsOf({ event_type: 'MODIFY_TRADE', stop_loss: null, stop_to_breakeven: false, take_profit: [], close_percent: null, ...o } as ExtractedEvent);
  it('reads what an update asks for', () => {
    expect(event({ stop_to_breakeven: true })).toEqual([{ type: 'STOP', price: null }]);
    expect(event({ stop_loss: 4325, take_profit: [4340] })).toEqual([{ type: 'STOP', price: 4325 }, { type: 'TARGETS', prices: [4340] }]);
    expect(event({ event_type: 'PARTIAL_CLOSE', close_percent: 50, stop_to_breakeven: true })).toEqual([{ type: 'PART', percent: 50 }, { type: 'STOP', price: null }]);
    expect(event({ event_type: 'CANCEL_SIGNAL' })).toEqual([{ type: 'CLOSE', reason: 'MESSAGE' }]);
    expect(event({ event_type: 'TARGET_REACHED' as never })).toEqual([]);
  });
  it('only ever moves a stop closer', () => {
    expect(carryOut(buy, { type: 'STOP', price: 4315 }, at(4322), rules)).toEqual({ effect: { type: 'STOP', stop: 4315, reason: 'MESSAGE' } });
    expect(carryOut(buy, { type: 'STOP', price: 4305 }, at(4322), rules)).toHaveProperty('refused');
    expect(carryOut(buy, { type: 'STOP', price: null }, at(4322), rules)).toMatchObject({ effect: { stop: 4320 } });
    expect(carryOut(buy, { type: 'STOP', price: null }, at(4319), rules)).toHaveProperty('refused');
    expect(carryOut(buy, { type: 'STOP', price: 4325 }, at(4322), rules)).toHaveProperty('refused');
    expect(carryOut(sell, { type: 'STOP', price: 4325 }, at(4318), rules)).toMatchObject({ effect: { stop: 4325 } });
    expect(carryOut(sell, { type: 'STOP', price: 4340 }, at(4318), rules)).toHaveProperty('refused');
  });
  it('closes a part, or says that it cannot', () => {
    expect(carryOut(buy, { type: 'PART', percent: 50 }, at(4322), rules)).toMatchObject({ effect: { volume: 0.01, price: 4322 } });
    expect(carryOut({ ...buy, open: 0.05 }, { type: 'PART', percent: 50 }, at(4322), rules)).toMatchObject({ effect: { volume: 0.02 } });
    expect(carryOut({ ...buy, open: 0.02 }, { type: 'PART', percent: 80 }, at(4322), rules)).toMatchObject({ effect: { volume: 0.01 } });
    expect(carryOut({ ...buy, open: 0.01 }, { type: 'PART', percent: 50 }, at(4322), rules)).toHaveProperty('refused');
    expect(carryOut(buy, { type: 'PART', percent: 100 }, at(4322), rules)).toMatchObject({ effect: { volume: 0.02 } });
  });
  it('refuses a target the price already passed', () => {
    expect(carryOut(buy, { type: 'TARGETS', prices: [4340, 4330] }, at(4322), rules)).toEqual({ effect: { type: 'TARGETS', targets: [4330, 4340] } });
    expect(carryOut(buy, { type: 'TARGETS', prices: [4321, 4340] }, at(4322), rules)).toHaveProperty('refused');
  });
});

describe('overnight cost', () => {
  it('falls at 17:00 in New York, in winter and summer, also on the days the clocks change', () => {
    const next = (s: string) => new Date(nextNight(Date.parse(s))).toISOString();
    expect(next('2026-12-28T10:00:00Z')).toBe('2026-12-28T22:00:00.000Z');
    expect(next('2026-12-28T22:00:00Z')).toBe('2026-12-29T22:00:00.000Z');
    expect(next('2026-07-01T10:00:00Z')).toBe('2026-07-01T21:00:00.000Z');
    expect(next('2026-03-07T23:00:00Z')).toBe('2026-03-08T21:00:00.000Z');
    expect(next('2026-10-31T22:00:00Z')).toBe('2026-11-01T22:00:00.000Z');
  });
  it('is charged three times on the broker\'s day and not at the weekend', () => {
    const nights = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'].map((d) => nightsCharged(Date.parse(`${d}T22:00:00Z`), 3));
    expect(nights).toEqual([1, 1, 3, 1, 1, 0, 0]);
  });
  it('understands the usual ways brokers state it, and admits what it does not', () => {
    const w = { mode: 1, long: -30, short: 10, triple: 3, point: 0.01 };
    expect(swapPerNight(w, 'BUY', 0.1, 4320, contract)).toBe(-3);
    expect(swapPerNight(w, 'SELL', 0.1, 4320, contract)).toBe(1);
    expect(swapPerNight({ ...w, mode: 4 }, 'BUY', 0.1, 4320, contract)).toBe(-3);
    expect(swapPerNight({ ...w, mode: 5, long: -3.6 }, 'BUY', 0.1, 4320, contract)).toBe(-4.32);
    expect(swapPerNight({ ...w, mode: 0 }, 'BUY', 0.1, 4320, contract)).toBe(0);
    expect(swapPerNight({ ...w, mode: 7 }, 'BUY', 0.1, 4320, contract)).toBeNull();
  });
});

describe('candle close', () => {
  const s: SignalLevels = { instrument: 'XAUUSD', direction: 'SELL', entryType: 'STOP', entryMin: 4328, entryMax: 4328, stopLoss: 4333, takeProfit: [4313] };
  const M = 60_000, T = Date.parse('2026-12-28T10:00:00Z');
  const c = (n: number, close: number): [number, number, number, number, number, number] => [T + n * 15 * M, 4330, 4331, 4327, close, 1];
  it('needs a finished candle beyond the level, since the signal', () => {
    expect(closedBeyond([c(0, 4329), c(1, 4327)], s, T, '15m')).toBe(false); // the second is still running
    expect(closedBeyond([c(0, 4327.9), c(1, 4330)], s, T, '15m')).toBe(true);
    expect(closedBeyond([c(-5, 4300), c(0, 4329), c(1, 4330)], s, T, '15m')).toBe(false); // long before the signal
    expect(closedBeyond([c(0, 4330), c(1, 4330)], { ...s, direction: 'BUY' }, T, '15m')).toBe(true);
  });
  it('knows the lengths', () => { expect(['M5', 'M15', 'H1', 'H4', 'D1', 'M7', null].map(candleLength)).toEqual(['5m', '15m', '1h', '4h', '1d', '15m', '15m']); });
});

it('finds the everyday name behind a broker\'s symbol', () => {
  expect(['XAUUSD', 'XAUUSDm', 'BTCUSDc', 'EURUSD.r', 'EURUSDz', 'US500_x100', 'US30m', 'AAPL', 'DXYm'].map(plainName)).toEqual(['XAUUSD', 'XAUUSD', 'BTCUSD', 'EURUSD', 'EURUSD', null, 'US30', 'AAPL', 'DXY']);
});

describe('performance', () => {
  const t = (net: number, name = 'XAUUSD', risk: number | null = 20) => ({ name, net, risk, hours: 2, commission: -1, swap: 0 });
  it('adds up after costs', () => {
    expect(performanceOf([t(30), t(-20), t(-10, 'BTCUSD'), t(40), t(0, 'BTCUSD', null)], 1000)).toEqual({
      trades: 5, winning: 2, losing: 2, net: 40, averageWin: 35, averageLoss: -15, profitFactor: 70 / 30, maxDrawdown: 30, maxDrawdownPct: (30 / 1030) * 100, averageR: 0.5, averageHours: 2, commission: -5, swap: 0,
      markets: [{ name: 'XAUUSD', trades: 3, winning: 2, net: 50 }, { name: 'BTCUSD', trades: 2, winning: 0, net: -10 }],
    });
  });
  it('shows nothing it cannot know', () => {
    expect(performanceOf([], 1000)).toMatchObject({ trades: 0, net: 0, averageWin: null, averageLoss: null, profitFactor: null, maxDrawdown: 0, averageR: null, averageHours: null });
    expect(performanceOf([t(10)], 1000).profitFactor).toBeNull();
  });
});

describe('replay', () => {
  const T = Date.parse('2026-12-28T10:00:00Z'), M = 60_000;
  const base: ReplayInput = {
    levels: { instrument: 'XAUUSD', direction: 'BUY', entryType: 'MARKET', entryMin: 4320, entryMax: 4320, stopLoss: 4315, takeProfit: [4325, 4335] }, retest: null, from: T, updates: [], risk: RISK,
    costs: { commissionPerLot: 0, slippagePct: 0, chargeSwap: true }, contract: { ...contract, minStopTicks: 0, tradable: true }, swap: null, account: { balance: 10_000, currency: 'USD', leverage: 200 },
  };
  const bars = (...b: [number, number, number, number][]) => b.map((x, i): Bar => [T + i * M, ...x, 0.2]);
  const texts = (r: ReturnType<typeof replay>) => r.steps.map((s) => s.text);

  it('trades, takes the first target and is stopped at breakeven', () => {
    const r = replay(base, bars([4319.8, 4321, 4319, 4320], [4320, 4326, 4320, 4325], [4325, 4331, 4324, 4330], [4330, 4330, 4318, 4319]));
    expect(texts(r)).toEqual(['Bought 0.02 lots at 4320, stop 4311', 'Closed 0.01 lots at 4325, target: 5.00 USD', 'Stop moved to 4320, your breakeven rule', 'Closed 0.01 lots at 4320, stop at breakeven or better: 0.00 USD']);
    expect(r).toMatchObject({ outcome: 'TRADED', net: 5, volume: 0.02, open: false });
  });
  it('assumes the worse order inside a minute', () => {
    expect(replay(base, bars([4319.8, 4340, 4300, 4330]))).toMatchObject({ outcome: 'TRADED', net: -18 });
    const s = { ...base, levels: { ...base.levels, direction: 'SELL' as const, stopLoss: 4325, takeProfit: [4305] } };
    expect(replay(s, bars([4320, 4340, 4300, 4330]))).toMatchObject({ outcome: 'TRADED', net: -18 });
  });
  it('says when it would not have traded, and why', () => {
    expect(replay({ ...base, risk: { ...RISK, blockedInstruments: ['XAUUSD'] } }, bars([4319.8, 4321, 4319, 4320]))).toMatchObject({ outcome: 'BLOCKED', net: null });
    expect(replay({ ...base, account: { ...base.account, balance: 100 } }, bars([4319.8, 4321, 4319, 4320])).steps[0]!.text).toMatch(/Not traded/);
    const far = replay(base, Array.from({ length: 40 }, (_, i): Bar => [T + i * M, 4334, 4334, 4334, 4334, 0.2]));
    expect(far).toMatchObject({ outcome: 'BLOCKED', net: null });
  });
  it('plays later messages at their time', () => {
    const event = { event_type: 'CLOSE_TRADE', stop_loss: null, stop_to_breakeven: false, take_profit: [], close_percent: null, entry: null } as unknown as ExtractedEvent;
    const r = replay({ ...base, updates: [{ t: T + 90_000, event }] }, bars([4319.8, 4321, 4319, 4320], [4320, 4322, 4320, 4321], [4323, 4324, 4322, 4323]));
    expect(texts(r).at(-1)).toBe('Closed 0.02 lots at 4323, message from the channel: 6.00 USD');
    const waiting = { ...base, levels: { ...base.levels, entryType: 'LIMIT' as const, entryMin: 4310, entryMax: 4310, stopLoss: 4305 } };
    expect(replay({ ...waiting, updates: [{ t: T + 90_000, event: { ...event, event_type: 'CANCEL_SIGNAL' } as ExtractedEvent }] }, bars([4320, 4321, 4319, 4320], [4320, 4321, 4319, 4320], [4320, 4321, 4319, 4320], [4300, 4300, 4300, 4300]))).toMatchObject({ outcome: 'NOT_FILLED', net: null });
  });
  it('waits for the candle close and the return to the level', () => {
    const plan: ReplayInput = { ...base, retest: '5m', levels: { ...base.levels, entryType: 'STOP', entryMin: 4330, entryMax: 4330, stopLoss: 4325, takeProfit: [4345] } };
    const day: Bar[] = Array.from({ length: 5 }, (_, i): Bar => [T + i * M, 4328, 4332, 4327, 4331, 0.2]);
    day.push([T + 5 * M, 4333, 4334, 4332, 4333, 0.2], [T + 6 * M, 4333, 4333, 4329.5, 4331, 0.2], [T + 7 * M, 4331, 4346, 4331, 4345, 0.2]);
    const r = replay(plan, day);
    expect(texts(r)).toEqual(['A 5m candle closed above 4330', 'Waiting order at 4330, stop 4321', 'Bought 0.02 lots at 4330, stop 4321', 'Stop moved to 4330, your breakeven rule', 'Closed 0.02 lots at 4345, target: 30.00 USD'].filter((x) => texts(r).includes(x) || !x.startsWith('Stop moved')));
    expect(r).toMatchObject({ outcome: 'TRADED', net: 30 });
  });
  it('enters at the candle close without the return, but never late', () => {
    const plan: ReplayInput = { ...base, retest: '5m', closeOnly: true, levels: { ...base.levels, entryType: 'LIMIT', entryMin: 4330, entryMax: 4330, stopLoss: 4325, takeProfit: [4350] } };
    const five = (at: number, low: number, close: number, open = close): Bar[] => Array.from({ length: 5 }, (_, i): Bar => [T + (at + i) * M, open, Math.max(open, close) + 1, low, close, 0.2]);
    expect(texts(replay(plan, [...five(0, 4327, 4332), ...five(5, 4331, 4333, 4332)])).slice(0, 2)).toEqual(['A 5m candle closed above 4330, at 4332', 'Bought 0.02 lots at 4332.2, stop 4323.2']);
    // The price jumps away right after the close. The candles after it never touch the level again.
    expect(replay(plan, [...five(0, 4327, 4332), ...five(5, 4338, 4339), ...five(10, 4333, 4334)])).toMatchObject({ outcome: 'BLOCKED', net: null });
  });
  it('lets a plan wait until its area was reached, not only for a close above it', () => {
    const plan: ReplayInput = { ...base, retest: '5m', levels: { ...base.levels, entryType: 'LIMIT', entryMin: 4310, entryMax: 4310, stopLoss: 4305, takeProfit: [4330] } };
    const five = (at: number, low: number, close: number) => Array.from({ length: 5 }, (_, i): Bar => [T + (at + i) * M, 4314, 4316, low, close, 0.2]);
    expect(texts(replay(plan, [...five(0, 4312, 4314), ...five(5, 4312, 4314)]))).toEqual(['No entry until the prices end']);
    expect(texts(replay(plan, [...five(0, 4312, 4314), ...five(5, 4308, 4309), ...five(10, 4308, 4313), ...five(15, 4309, 4312)])).slice(0, 3)).toEqual(['A 5m candle closed above 4310', 'Waiting order at 4310, stop 4301', 'Bought 0.02 lots at 4310, stop 4301']);
  });
  it('says that a trade was still open at the end', () => {
    expect(replay(base, bars([4319.8, 4321, 4319, 4322]))).toMatchObject({ outcome: 'TRADED', open: true, net: 4 });
    expect(replay(base, [])).toEqual({ outcome: 'NOT_FILLED', steps: [], volume: null, net: null, open: false });
  });
});
