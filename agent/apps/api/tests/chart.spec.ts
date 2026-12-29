import { readFileSync } from 'node:fs';
import type { ExtractedEvent } from '@agent/shared';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { chartArea, findBoxes, fitScale } from '@agent/shared';
import { TextReader } from '../src/chart/ocr.js';
import { pictureType, named, readChart } from '../src/chart/read.js';
import { chartEvents, doubtsOfOwnPicture, FROM_PICTURE, withChart } from '../src/chart/signal.js';
import { extractWithRules } from '../src/signals/rules.js';

export const chart = (name: string) => readFileSync(new URL(`fixtures/${name}.jpg`, import.meta.url));
const reader = new TextReader();
afterAll(() => reader.close());

describe('reading a chart', { timeout: 60_000 }, () => {
  it('reads both plans, their conditions and the current price exactly', async () => {
    const r = await readChart(chart('btc-two-plans'), reader);
    expect(r).toMatchObject({ instrument: 'BTCUSD', timeframe: 'M15', price: 60402.5, problem: null });
    expect(r.plans).toMatchObject([
      { direction: 'BUY', entry: 60631.2, stop: 60552.4, target: 61310.6, measured: [] },
      { direction: 'SELL', entry: 59938.4, stop: 60014.8, target: 59402.6, measured: [] },
    ]);
    expect(Math.abs(r.plans[0]!.lines[0]! - 60970)).toBeLessThan(12);
    const [buy, sell] = chartEvents(r);
    expect(buy).toMatchObject({ event_type: 'NEW_TRADE', entry: { type: 'STOP', min: 60631.2 }, stop_loss: 60552.4, take_profit: [61310.6] });
    expect(buy!.ambiguities.join()).toMatch(/LONG ABOVE 60,620 \/ 60,650 WITH RETEST.*NO RETEST NO TRADE.*Need Retest & cc/);
    expect(buy!.ambiguities.join()).not.toContain('SHORT ENTRY');
    expect(sell!.ambiguities.join()).toContain('SHORT ENTRY BELOW 59,940');
  });

  it('reads a small, compressed copy', async () => {
    const r = await readChart(await sharp(chart('btc-two-plans')).resize(700).jpeg({ quality: 70 }).toBuffer(), reader);
    for (const [i, want] of [[60631.2, 60552.4, 61310.6], [59938.4, 60014.8, 59402.6]].entries()) {
      const p = r.plans[i]!;
      [p.entry, p.stop, p.target].forEach((v, k) => expect(Math.abs(v - want[k]!)).toBeLessThan(8));
    }
  });

  it('ignores the phone screen around a chart', async () => {
    const phone = await sharp(chart('btc-two-plans')).extend({ top: 500, bottom: 500, background: '#000' }).png().toBuffer();
    expect((await readChart(phone, reader)).plans).toMatchObject([{ entry: 60631.2, stop: 60552.4, target: 61310.6 }, { entry: 59938.4, stop: 60014.8, target: 59402.6 }]);
  });

  it('reads dark charts, and calls an entry above the price of a sell a limit order', async () => {
    const r = await readChart(chart('gold-dark'), reader);
    expect(r).toMatchObject({ instrument: 'XAUUSD', timeframe: 'M5', price: 4334.2, plans: [{ direction: 'SELL', entry: 4338.5, stop: 4343.75, target: 4322.25, measured: [] }] });
    expect(chartEvents(r)[0]!.entry!.type).toBe('LIMIT');
  });

  it('reads a small wide chart with buttons above, a covered thin stop side and text on the box', async () => {
    // Telegram compresses pictures, and does so again when they are sent on.
    for (const [quality, width] of [[90, 1280], [70, 1280], [55, 1280], [80, 1000]] as const) {
      const r = await readChart(await sharp(chart('gold-wide')).resize(width).jpeg({ quality }).toBuffer(), reader);
      expect(r).toMatchObject({ instrument: 'XAUUSD', ...(width > 1000 && { timeframe: 'M5' }), price: 3590.77, plans: [{ direction: 'SELL', entry: 3583.68, stop: 3585.67, target: 3567.09, measured: [] }] });
      const [sell] = chartEvents(r);
      expect(sell).toMatchObject({ entry: { type: 'STOP', min: 3583.68 } });
      expect(doubtsOfOwnPicture(sell!.ambiguities)).toEqual([]);
    }
  });

  it('reads round thin digits in pale letters, beside a name tag, after two compressions', async () => {
    const r = await readChart(chart('gold-wide-round'), reader);
    expect(r).toMatchObject({ instrument: 'XAUUSD', price: 3590.77, plans: [{ direction: 'SELL', entry: 3583.68, stop: 3585.67, target: 3567.09, measured: [] }] });
    expect(doubtsOfOwnPicture(chartEvents(r)[0]!.ambiguities)).toEqual([]);
  });

  it('knows a market with the letters a broker adds', () => {
    const market = (text: string) => { const r = named({ text: [text], price: null, plans: [], problem: null }); return [r.instrument, r.timeframe]; };
    expect(market('XAUUSDp . 5  03.590.47 H3.59')).toEqual(['XAUUSD', 'M5']);
    expect(market('XAUUSD.p')).toEqual(['XAUUSD', null]);
    expect(market('BTCUSDm . 15')).toEqual(['BTCUSD', 'M15']);
    expect(market('SETUP LONG')).toEqual([null, null]);
  });

  it('finds the same covered box upside down as a buy', async () => {
    const box = async (flip: boolean) => {
      const { data, info } = await sharp(chart('gold-wide')).flip(flip).raw().toBuffer({ resolveWithObject: true });
      const img = { data, width: info.width, height: info.height };
      return { height: info.height, all: findBoxes(img, chartArea(img)) };
    };
    const [sell, buy] = [await box(false), await box(true)];
    expect([sell.all.map((b) => b.direction), buy.all.map((b) => b.direction)]).toEqual([['SELL'], ['BUY']]);
    for (const k of ['entry', 'stop', 'target'] as const) expect(Math.abs(buy.all[0]![k] - (sell.height - sell.all[0]![k])), k).toBeLessThanOrEqual(2);
  });

  it('says so when prices were only measured', async () => {
    const r = await readChart(chart('gold-no-labels'), reader);
    const p = r.plans[0]!;
    expect(p.measured).toEqual(['entry', 'stop', 'target']);
    [[p.entry, 4328.5], [p.stop, 4323.5], [p.target, 4343.5]].forEach(([a, b]) => expect(Math.abs(a! - b!)).toBeLessThan(0.15));
    expect(chartEvents(r)[0]).toMatchObject({ extraction_confidence: 0.7 });
    expect(chartEvents(r)[0]!.ambiguities.join()).toContain('No printed price was found for the entry, stop loss, target');
  });

  it('finds no trade where none is drawn', async () => {
    expect(await readChart(chart('gold-no-trade'), reader)).toMatchObject({ plans: [], problem: 'No long or short box was found on it.' });
    const photo = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#7a4', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();
    expect((await readChart(photo, reader)).plans).toEqual([]);
  });

  it('accepts only real pictures', async () => {
    expect(await pictureType(chart('gold-dark'))).toBe('image/jpeg');
    expect(await pictureType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'))).toBeNull();
    expect(await pictureType(Buffer.from('hello'))).toBeNull();
  });
});

it('knows which words on a chart ask for no more than the retest rule', () => {
  const left = (...text: string[]) => doubtsOfOwnPicture([FROM_PICTURE, `Conditions on the chart: ${text.map((t) => `"${t}"`).join(', ')}.`]).length;
  expect(left('LONG ABOVE 48,050 / 48,100 WITH RETEST', 'NO RETEST NO TRADE', 'Need Retest & cc')).toBe(0);
  expect(left('WAIT FOR RETEST', 'SELL FROM RESISTANCE')).toBe(0);
  expect(left('Wait for active', 'SHORT TRADE 3582 FTER RETEST')).toBe(0); // Not entered yet, which is what the rule waits for.
  for (const t of ['WAIT FOR ACTIVE AFTER NEWS', 'TRADE ACTIVE', 'SHORT NO TRADE', 'NO TRADE', 'WAIT', 'short only after news', 'long idea closed', 'buy ख़बर']) expect(left('NEED RETEST', t), t).toBe(1);
  // The owner's own stop distance replaces the stop on the picture. The entry and the target still have to be printed.
  const measured = (...names: ('entry' | 'stop' | 'target')[]) => chartEvents({ instrument: 'XAUUSD', timeframe: null, price: 3590, text: [], problem: null, plans: [{ direction: 'SELL', entry: 3583.68, stop: 3585.7, target: 3567.09, lines: [], measured: names }] })[0]!.ambiguities;
  expect([[measured('stop'), true], [measured('stop'), false], [measured('entry', 'stop'), true], [measured('target'), true]].map(([d, own]) => doubtsOfOwnPicture(d as string[], '', own as boolean).length)).toEqual([0, 1, 1, 1]);
  expect(doubtsOfOwnPicture([FROM_PICTURE, 'The AI read a different entry: 1 instead of 2.'])).toHaveLength(1);
});

it('ignores misread prices on the scale, and refuses a scale it cannot trust', () => {
  const ticks = [0, 1, 2, 3, 4].map((i) => ({ y: 100 + i * 60, price: 4300 - i * 5 }));
  const s = fitScale([...ticks, { y: 220, price: 1290 }, { y: 400, price: 4200 }], 600)!;
  expect(s.ticks).toBe(5);
  expect(s.priceAt(130)).toBeCloseTo(4297.5);
  expect(fitScale(ticks.slice(0, 3), 600)).toBeNull();
});

describe('caption and chart together', () => {
  const plan = chartEvents({ instrument: 'XAUUSD', timeframe: 'M5', price: 4330, text: ['WAIT FOR RETEST'], problem: null, plans: [{ direction: 'SELL', entry: 4328, stop: 4333, target: 4313, measured: [], lines: [] }] });
  const join = (caption: string): ExtractedEvent[] => withChart(extractWithRules(caption), plan);
  const doubts = (caption: string) => join(caption)[0]!.ambiguities.join(' ');

  it('uses the chart when the caption gives no instruction', () => { expect(join('')).toEqual(plan); });
  it('keeps the caption and adds the conditions when both agree', () => {
    const [e] = join('Gold sell now 4328 SL 4333 TP 4313');
    expect(e).toMatchObject({ stop_loss: 4333, ambiguities: ['Conditions on the chart: "WAIT FOR RETEST".'] });
  });
  it('fills in what the caption leaves out, but asks', () => {
    expect(join('Gold sell now 4328')[0]).toMatchObject({ stop_loss: 4333, take_profit: [4313] });
    expect(doubts('Gold sell now 4328')).toContain('Read from a picture');
  });
  it('never chooses between two different values', () => {
    expect(doubts('Gold sell now 4328 SL 4338 TP 4313')).toContain('different stop losses: 4338 and 4333');
    expect(doubts('Gold buy now 4328 SL 4320 TP 4340')).toContain('does not match the text');
    expect(doubts('Silver sell now 4328 SL 4333 TP 4313')).toContain('The text says XAGUSD, but the chart shows XAUUSD.');
  });
  it('does not open a trade from a chart sent with an update', () => {
    expect(join('Gold close half and move SL to entry').map((e) => e.event_type)).not.toContain('NEW_TRADE');
  });
});
