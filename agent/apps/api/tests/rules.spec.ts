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
