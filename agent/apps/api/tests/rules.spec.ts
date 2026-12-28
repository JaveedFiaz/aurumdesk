import { extractionSchema } from '@agent/shared';
import { describe, expect, it } from 'vitest';
import { resolveInstrument } from '../src/signals/instruments.js';
import { normalize } from '../src/signals/normalize.js';
import { extractWithRules } from '../src/signals/rules.js';
import messages from './fixtures/messages.json' with { type: 'json' };

describe('reading written messages', () => {
  it.each(messages)('$text', ({ text, events, clear }) => {
    const got = extractWithRules(text);
    extractionSchema.parse({ events: got });
    expect(got).toHaveLength(events.length);
    got.forEach((e, i) => expect(e).toMatchObject(events[i]!));
    expect(got.every((e) => e.ambiguities.length === 0), JSON.stringify(got.map((e) => e.ambiguities))).toBe(clear);
  });
});

describe('the order type', () => {
  it.each([['BUY GOLD LIMIT 3590', 'LIMIT'], ['sell btc/usd limit 3600', 'LIMIT'], ['BUY LIMIT GOLD 3590', 'LIMIT'], ['buy the limit gold 3590', 'MARKET']])('of "%s" is %s', (text, type) => {
    expect(extractWithRules(`${text}\nSL 3581\nTP 3610`)[0]!.entry).toMatchObject({ type });
  });
});

describe('instruments and numbers', () => {
  it.each([['Gold', 'XAUUSD'], ['bitcoin', 'BTCUSD'], ['BTC/USDT', 'BTCUSD'], ['Ethereum', 'ETHUSD'], ['nas 100', 'USTEC'], ['aud/cad', 'AUDCAD'],
    ['golden', null], ['gold and silver', null], ['TSLA', null]])('%s is %s', (name, symbol) => expect(resolveInstrument(name)).toBe(symbol));
  it.each([['4,320.50', '4320.50'], ['98,500', '98500'], ['1,0850', '1.0850'], ['4325,4330', '4325,4330']])('%s is read as %s', (a, b) => expect(normalize(a)).toBe(b));
});

describe('text the rules cannot fully read', () => {
  it.each([
    ['गोल्ड में खरीदारी करें 4320, stop 4315 target 4330', 'TP_UPDATE'],
    ['gold ko 4320 par kharido, stop 4315 target 4330', 'TP_UPDATE'],
    ['Gold buy now 4320 SL 4315 TP 4330 شكرا', 'NEW_TRADE'],
  ])('is never treated as clear: %s', (text, type) => {
    const events = extractWithRules(text);
    expect(events[0]!.event_type).toBe(type);
    expect(events.every((e) => e.ambiguities.length > 0)).toBe(true);
  });
  it('is reported when it contains numbers', () => {
    expect(extractWithRules('सोना खरीदें 4320')[0]!.event_type).toBe('UNKNOWN');
    expect(extractWithRules('शुभ प्रभात')[0]!.event_type).toBe('COMMENTARY');
  });
});

describe('conditional plans, as drawn on the channel\'s charts', () => {
  it.each([
    'BTCUSD long above 48050 / 48100 with retest SL 48013 TP 48687',
    'BTCUSD long above 48050 SL 48013 TP 48687',
    'BTCUSD long 48071 with retest SL 48013 TP 48687',
    'BTCUSD short entry below 47500 with retest, SL 47545 TP 46932',
    'BTCUSD long 48071 SL 48013 TP 48687 after candle close',
    'BTCUSD long 48071 SL 48013 TP 48687, need cc',
  ])('is never clear: %s', (text) => {
    const [e] = extractWithRules(text);
    expect(e).toMatchObject({ event_type: 'NEW_TRADE', instrument: 'BTCUSD' });
    expect(e!.ambiguities).not.toEqual([]);
  });
  it('does not turn a two-sided plan into a trade or an update', () => {
    const plan = 'BTC USD 15 MIN TF\nWAIT FOR RETEST\nNO RETEST NO TRADE\nLONG ABOVE 48,050 / 48,100 WITH RETEST\nSCALPING BELOW 47,750\nSHORT ENTRY BELOW 47,500 WITH RETEST';
    expect(extractWithRules(plan).map((e) => e.event_type)).toEqual(['UNKNOWN']);
  });
});
