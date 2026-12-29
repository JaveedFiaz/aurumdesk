/**
 * Everyday names to standard symbols. This only recognises what a message is
 * talking about. Whether the broker offers it, and under which exact name, is
 * checked against the broker's own catalogue before any order.
 */
const NAMES: [symbol: string, pattern: string][] = [
  ['XAUUSD', 'xau\\s*/?\\s*usd|xau|gold'],
  ['XAGUSD', 'xag\\s*/?\\s*usd|xag|silver'],
  ['BTCUSD', 'btc\\s*/?\\s*usdt?|btc|bitcoin'],
  ['ETHUSD', 'eth\\s*/?\\s*usdt?|eth|ethereum'],
  ['SOLUSD', 'sol\\s*/?\\s*usdt?|solana'],
  ['XRPUSD', 'xrp\\s*/?\\s*usdt?|xrp|ripple'],
  ['US30', 'us\\s?30|dow\\s?jones|dj30'],
  ['USTEC', 'ustec|us\\s?tec|nas\\s?100|us\\s?100|nasdaq(?:\\s?100)?'],
  ['US500', 'us\\s?500|s\\s?&\\s?p\\s?500|spx\\s?500|sp\\s?500'],
  ['DE30', 'de\\s?[34]0|ger\\s?[34]0|dax(?:\\s?[34]0)?'],
  ['UK100', 'uk\\s?100|ftse(?:\\s?100)?'],
  ['JP225', 'jp\\s?225|nikkei(?:\\s?225)?'],
  ['USOIL', 'us\\s?oil|wti|crude(?:\\s+oil)?'],
  ['UKOIL', 'uk\\s?oil|brent'],
  ['XNGUSD', 'xng\\s*/?\\s*usd|nat(?:ural)?\\s?gas'],
  ['GBPUSD', 'cable'],
];
const CURRENCIES = 'usd|eur|gbp|jpy|chf|cad|aud|nzd|sgd|hkd|zar|try|mxn|nok|sek|dkk|pln|cnh|thb';

const NAMED = new RegExp(`(?<![a-z0-9])(?:${NAMES.map(([, p]) => `(${p})`).join('|')})(?![a-z0-9])`, 'g');
const PAIR = new RegExp(`(?<![a-z0-9])(${CURRENCIES})\\s?/?\\s?(${CURRENCIES})(?![a-z0-9])`, 'g');

export interface InstrumentMention { symbol: string; index: number; length: number }

/** `text` must be lower case. Mentions are returned in reading order. */
export function findInstruments(text: string): InstrumentMention[] {
  const found: InstrumentMention[] = [];
  for (const m of text.matchAll(NAMED)) {
    found.push({ symbol: NAMES[m.slice(1).findIndex((g) => g !== undefined)]![0], index: m.index, length: m[0].length });
  }
  for (const m of text.matchAll(PAIR)) {
    if (m[1] !== m[2]) found.push({ symbol: `${m[1]}${m[2]}`.toUpperCase(), index: m.index, length: m[0].length });
  }
  return found.sort((a, b) => a.index - b.index);
}

/** The symbol for a name given by a person or a model, or null when it is not recognised. */
export function resolveInstrument(name: string): string | null {
  const mentions = findInstruments(name.toLowerCase());
  return mentions.length === 1 ? mentions[0]!.symbol : null;
}
