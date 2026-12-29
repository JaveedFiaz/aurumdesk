import type { EventType, ExtractedEvent } from '@agent/shared';
import { findInstruments } from './instruments.js';
import { hasOtherScript, normalize, numbersIn } from './normalize.js';

/**
 * Reads the usual written signal formats without any AI. It is deliberately
 * narrow: whatever it does not fully understand becomes an ambiguity, UNKNOWN or
 * COMMENTARY, never a guess.
 */

const NUM = '\\d+(?:\\.\\d+)?';
const SL = "stop\\s*-?\\s*loss(?:es)?|s\\s?[./]\\s?l\\b\\.?|\\bsl\\b|\\bstops?\\b";
const TP = "take\\s*-?\\s*profits?|t\\s?[./ ]\\s?p\\b\\.?|\\bprofit(?=\\s*[:=@-]?\\s*\\d{3})|\\btps?(?=\\s*\\d|\\b)|\\btargets?(?=\\s*\\d|\\b)|\\btgts?(?=\\s*\\d|\\b)";
const ORDINAL = '(?:first|second|third|fourth|fifth|final|last|next|1st|2nd|3rd|4th|5th)';
const BE = "break\\s*-?\\s*even|\\bb\\.?e\\b|\\bentry(?: price| point| level)?\\b|cost price|\\bcost\\b";
const DIRECTION = /\b(buy|buying|long|sell|selling|short)\b(?!\s*(?:term|side|sellers|liquidity|pressure|volume|zone\b(?!\s*:?\s*\d)))(?:\s*-?\s*(limit|stop(?!\s*-?\s*loss))\b)?/g;

const TIMEFRAME = /\b(?:m(1|5|15|30)|h(1|4)|(1|5|15|30)\s?-?(?:m|min|mins|minutes?)|(1|4)\s?-?(?:h|hr|hrs|hours?)|(daily|weekly)(?=\s*(?:chart|tf|timeframe|candle)))\b(?:\s*(?:chart|tf|timeframe))?/g;
/** Numbers that are never prices. */
const NOISE = [
  new RegExp(`(?:risk\\s*-?\\s*(?:to\\s*-?\\s*)?reward|r\\s?:?\\s?r)\\s*(?:ratio)?\\s*[:=]?\\s*${NUM}(?:\\s*[:/]\\s*${NUM})?`, 'g'),
  // A ratio such as 1:3, but not the "1: 4323" of "TP 1: 4323".
  /(?<!(?:tp|tps|target|targets|tgt|entry|profit)\s?)\b1\s?:\s?\d{1,2}(?:\.\d)?(?![\d.])/g,
  /\b\d{1,2}[/.-]\d{1,2}[/.-](?:20)?\d{2}\b/g,
  /\+\s?\d+(?:\.\d+)?/g,
  /\b\d{1,2}:\d{2}(?:\s?[ap]m)?\b/g,
  // The ratio in "TP 1:2 4323", which is followed by the price itself.
  /(?<=\b(?:tps?|targets?|profit)\s?[(:=]?\s?)1\s?:\s?\d(?=[\s)=:@-]+\d{3})/g,
  new RegExp(`(?<![\\d.])${NUM}[^\\S\\n]*(?:lots?\\b|%|percent\\b|x\\b|hours?\\b|hrs?\\b|minutes?\\b|mins?\\b|trades?\\b|positions?\\b|entries\\b|signals?\\b|members?\\b)`, 'g'),
  /\blots?\s*(?:size)?\s*[:=]?\s*\d+(?:\.\d+)?/g,
  /#\s?\d+/g,
];

const HEDGE = /\b(?:if|unless|might|may|could|would|should we|maybe|perhaps|possible|possibly|potential|potentially|looking (?:for|to|at)|watch(?:ing)?|waiting|wait for|wait until|wait|consider(?:ing)?|thinking|plan(?:ning)?|expect(?:ing)?|prefer|bias|likely|only (?:after|when|above|below)|on (?:a )?(?:break|retest|confirmation)|after (?:a )?(?:break|retest|confirmation)|once|idea|re-?tests?|candle (?:close|closing|closes)|need cc|cc)\b|\?|\b(?:buy|sell|long|short|entry)\b[^\d\n]{0,15}\b(?:above|below|over|under)\s+\d/;
export const HEDGED = 'The wording is conditional or uncertain.';
// Within one line, and not "stop loss 3615 take profit 3585".
const NEGATED = /\b(?:do not|don't|dont|never|no need to|not (?:to )?|avoid|stop(?!\s*-?\s*loss))[^\S\n]+(?:[a-z]\w*[^\S\n]+){0,2}?(?:buy|buying|sell|selling|long|short|enter|close|closing|cancel|move|exit|take(?!\s*-?\s*profit)|trade)\b|\bno (?:trades?|entry|buy|sell)\b/;
const PAST = /\b(?:was|were|had|yesterday|last (?:week|night|month)|bought|sold|results?|recap|earlier)\b/;
/** Words that suggest the trade described is finished or already managed. */
const OVER = /\b(?:cancel(?:led|ed)?|hit|smashed|reached|achieved|congrat\w*|running|closed|not valid|no longer|invalid|expired)\b/;
const CONDITIONAL = /\b(?:after|when|once|if|until|as soon as)\b/;
const CORRECTION = new RegExp(`(${NUM})\\s*[,.]?\\s*(?:no|sorry|no sorry|i mean|actually|rather|correction|oops)[\\s,.:]+(?:it's |its |that's |make it )?(${NUM})`, 'g');

const blank = (event_type: EventType): ExtractedEvent => ({
  event_type, instrument: null, direction: null, entry: null, stop_loss: null, stop_to_breakeven: false, take_profit: [],
  target_reached: null, close_percent: null, timeframe: null, extraction_confidence: 0.95, ambiguities: [],
});

const side = (word: string): 'BUY' | 'SELL' => (/^(?:buy|long)/.test(word) ? 'BUY' : 'SELL');
const unique = <T>(xs: T[]) => [...new Set(xs)];
const LABELLED = new RegExp(`(?:${SL}|${TP}|\\bentry\\b)\\s*[:=@-]?\\s*$`);
/** Replaces with spaces, so every index still points at the same place. A price right after its label stays: "TP 4323 trade". */
const erase = (s: string, re: RegExp) => s.replace(re, (m, ...rest) => {
  const price = /^\d{3,}(?:\.\d+)?(?=[^\S\n]*(?:x|trades?|positions?|entries|signals?|members?)$)/.exec(m)?.[0] ?? '';
  const at = rest.find((x): x is number => typeof x === 'number')!;
  return price && LABELLED.test(s.slice(0, at)) ? price + ' '.repeat(m.length - price.length) : ' '.repeat(m.length);
});

function finish(e: ExtractedEvent): ExtractedEvent {
  e.ambiguities = unique(e.ambiguities);
  e.extraction_confidence = Math.max(0.3, Math.round((0.95 - 0.2 * e.ambiguities.length) * 100) / 100);
  return e;
}

export function timeframeOf(text: string): string | null {
  const m = [...text.matchAll(TIMEFRAME)][0];
  if (!m) return null;
  const minutes = m[1] ?? m[3];
  const hours = m[2] ?? m[4];
  return minutes ? `M${minutes}` : hours ? `H${hours}` : m[5] === 'daily' ? 'D1' : 'W1';
}

const FIRST_PRICE = new RegExp(`\\b(?:buy|sell|long|short)\\b[^\\d\\n]*(\\d{3,}(?:\\.\\d+)?)`);
const LABELLED_PRICE = new RegExp(`((?:${SL}|${TP})[^\\S\\n]*[:=@-]?[^\\S\\n]*)(\\+?)([^\\S\\n]*)(\\d{3,}(?:\\.\\d+)?)(\\s*(?:%|(?:lots?|x|mins?|minutes?|hours?|hrs?|points?|pips?|pts?|percent)\\b))?`, 'g');
/** A stop or target close to the entry is a price, whatever is written around it: "sell 3583 tp +3563 points". */
function withoutUnits(text: string): string {
  const entry = Number(FIRST_PRICE.exec(text)?.[1]);
  if (!entry) return text;
  return text.replace(LABELLED_PRICE, (whole, label: string, plus: string, gap: string, price: string, unit = '') => (
    Math.abs(Number(price) - entry) > entry * 0.1 ? whole : `${label}${' '.repeat(plus.length)}${gap}${price}${unit.replace(/\S/g, ' ')}`));
}

interface Levels { entry: number[]; stop: number[]; targets: number[]; pips: Set<'stop' | 'targets'>; ambiguities: string[] }

/** Assigns every price to the label written before it: "sl 4315 tp 4325 4330". */
function readLevels(source: string): Levels {
  const out: Levels = { entry: [], stop: [], targets: [], pips: new Set(), ambiguities: [] };
  let text = source;
  for (const m of findInstruments(text)) text = text.slice(0, m.index) + ' '.repeat(m.length) + text.slice(m.index + m.length);
  text = withoutUnits(text);
  for (const re of [...NOISE, TIMEFRAME]) text = erase(text, re);

  text = text.replace(CORRECTION, (whole, _old: string, corrected: string) => {
    out.ambiguities.push(`A price was corrected to ${corrected} within the message.`);
    return corrected.padStart(whole.length);
  });
  text = erase(text, new RegExp(`\\bnot\\s+(?:at\\s+)?${NUM}`, 'g'));

  // "4320-25" is shorthand for 4320 to 4325.
  text = text.replace(/(?<![\d.])(\d{3,6})\s?[-/]\s?(\d{1,3})(?![\d.])/g, (whole, a: string, b: string) => {
    if (b.length >= a.length) return whole;
    const full = a.slice(0, -b.length) + b;
    out.ambiguities.push(`"${whole.trim()}" was read as ${a} to ${full}.`);
    return `${a} ${full}`;
  });

  const token = new RegExp(
    `(?<dir>\\b(?:buy|sell|long|short)\\b(?:\\s*-?\\s*(?:limit|stop(?!\\s*-?\\s*loss))\\b)?)`
    + `|(?<sl>${SL})`
    + `|(?<tp>(?:${ORDINAL}\\s+)?(?:${TP})(?:\\s*(?:number\\s*)?[1-9](?!\\d|\\.\\d))?)`
    + `|(?<entry>\\b(?:entry|enter|entries|price|zone)\\b(?:\\s*[1-9](?!\\d|\\.\\d))?)`
    + `|(?<pips>${NUM}\\s*(?:pips?|points?|pts?)\\b)`
    + `|(?<num>${NUM})`, 'g');
  let label: 'entry' | 'stop' | 'targets' = 'entry';
  for (const m of text.matchAll(token)) {
    const g = m.groups!;
    if (g.dir || g.entry) label = 'entry';
    else if (g.sl) label = 'stop';
    else if (g.tp) label = 'targets';
    else if (g.pips) { if (label !== 'entry') out.pips.add(label); }
    else out[label].push(Number(g.num));
  }
  out.entry = unique(out.entry);
  out.stop = unique(out.stop);
  out.targets = unique(out.targets);
  return out;
}

function readTrade(text: string): ExtractedEvent {
  // "buy gold limit" means "buy limit gold". "Buy gold stop 3581" stays a stop loss: it could be either.
  text = text.replace(/\b(buy|sell|long|short)\s+([a-z]+(?:\s?\/\s?[a-z]+)?)\s+limit\b/g, (whole, d: string, name: string) => (findInstruments(name).length ? `${d} limit ${name}` : whole));
  const e = blank('NEW_TRADE');
  const instruments = unique(findInstruments(text).map((m) => m.symbol));
  const directions = [...text.matchAll(DIRECTION)];
  const sides = unique(directions.map((d) => side(d[1]!)));
  const levels = readLevels(text);
  e.ambiguities.push(...levels.ambiguities);

  e.instrument = instruments[0] ?? null;
  if (instruments.length > 1) {
    e.instrument = null;
    e.ambiguities.push(`More than one instrument is mentioned: ${instruments.join(', ')}.`);
  }
  if (sides.length === 1) e.direction = sides[0]!;
  else e.ambiguities.push('Both buy and sell are mentioned.');

  const order = directions.find((d) => d[2])?.[2];
  const type = order === 'limit' ? 'LIMIT' : order === 'stop' ? 'STOP' : /\bpending\b/.test(text) ? 'LIMIT' : 'MARKET';
  if (levels.entry.length > 2) e.ambiguities.push(`Several entry prices are given: ${levels.entry.join(', ')}.`);
  if (levels.entry.length) e.entry = { type, min: Math.min(...levels.entry), max: Math.max(...levels.entry) };
  else if (/\b(?:now|market|instant(?:ly)?|immediately|cmp)\b/.test(text)) e.entry = { type: 'MARKET', min: null, max: null };

  e.stop_loss = levels.stop[0] ?? null;
  if (levels.stop.length > 1) e.ambiguities.push(`Several stop loss prices are given: ${levels.stop.join(', ')}.`);
  if (levels.pips.has('stop') && e.stop_loss === null) e.ambiguities.push('The stop loss is given as a distance, not a price.');
  if (levels.pips.has('targets') && !levels.targets.length) e.ambiguities.push('The take profit is given as a distance, not a price.');
  e.take_profit = levels.targets;
  e.timeframe = timeframeOf(text);
  // Safety net: a number that looks like a price for this trade but was not used means something was missed.
  const reference = e.stop_loss ?? e.entry?.min;
  if (reference) {
    const used = new Set([...levels.entry, ...levels.stop, ...levels.targets]);
    const missed = [...numbersIn(text)].filter((n) => !used.has(n) && Math.abs(n / reference - 1) < 0.2 && !(reference < 20 && Number.isInteger(n)));
    if (missed.length) e.ambiguities.push(`Not understood: ${missed.join(', ')}.`);
  }
  // Closing advice such as "move SL to entry after TP1" does not make the trade itself uncertain.
  const setup = text.split(/[\n.!;](?=\s|$)/).filter((c) => !new RegExp(`(?:\\bmove\\b|\\bclose\\b|\\bsecure\\b|${SL}).*\\b(?:after|when|once)\\s+(?:${TP})|\\b(?:after|when|once)\\s+(?:${TP}).*(?:${SL}|\\bclose\\b|\\bsecure\\b)`).test(c)).join('\n');
  if (new RegExp(`(?:${SL}|${TP})[^\\d\\n]*\\b(?:below|above|under|over|near)\\b\\s*${NUM}`).test(text)) e.ambiguities.push('A price is given as "above" or "below", not exactly.');
  if (OVER.test(setup)) e.ambiguities.push('The message may describe a trade that is already over.');
  if (HEDGE.test(setup)) e.ambiguities.push(HEDGED);
  if (NEGATED.test(setup)) e.ambiguities.push('The message also says not to trade.');
  return finish(e);
}

/** Splits a message holding several setups. Each starts where a direction and an instrument share a line. */
function splitSetups(text: string): string[] {
  const starts: { index: number; key: string }[] = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    const dirs = [...line.matchAll(DIRECTION)], names = findInstruments(line);
    // Line breaks are lost in some copies: "gold buy 4320 sl 4310 tp 4340 gold sell 4300 sl 4310 tp 4280".
    const pairs = dirs.length > 1 ? names.flatMap((n) => {
      const d = dirs.find((x) => /^\s*$/.test(line.slice(Math.min(n.index + n.length, x.index + x[0].length), Math.max(n.index, x.index))));
      return d ? [{ index: offset + Math.min(n.index, d.index), key: `${side(d[1]!)} ${n.symbol}` }] : [];
    }) : [];
    const whole = pairs.length > 1 && pairs.length === dirs.length && pairs.every((p, i) => new RegExp(`(?:${SL})[^]*(?:${TP})|(?:${TP})[^]*(?:${SL})`).test(text.slice(p.index, pairs[i + 1]?.index)));
    if (whole) starts.push(...pairs);
    else if (dirs[0] && names[0]) starts.push({ index: offset, key: `${side(dirs[0][1]!)} ${names[0].symbol}` });
    offset += line.length + 1;
  }
  if (unique(starts.map((s) => s.key)).length < 2) return [text];
  return starts.map((s, i) => text.slice(i === 0 ? 0 : s.index, starts[i + 1]?.index)).filter((p) => /\d/.test(p));
}

/** Instructions about a trade that already exists. */
function readUpdates(text: string): ExtractedEvent[] {
  const found: ExtractedEvent[] = [];
  const instruments = unique(findInstruments(text).map((m) => m.symbol));
  const sides = unique([...text.matchAll(DIRECTION)].map((d) => side(d[1]!)));

  const clauses = text.split(/\n|[.!;](?=\s|$)/).flatMap((sentence) => sentence
    .split(/,?\s+(?:and|then|&)\s+(?=(?:clos|mov|shift|set|tak|secur|book|trail|cancel|sl\b|stop|tp))|,\s+(?=[a-z])/)
    .map((clause) => ({ clause, sentence })));
  for (const { clause, sentence } of clauses) {
    if (!clause.trim() || NEGATED.test(clause)) continue;
    const levels = readLevels(clause);
    const percent = clause.match(new RegExp(`(${NUM})\\s*(?:%|percent)`));
    let e: ExtractedEvent | null = null;

    if (/\b(?:cancel(?:led|ed)?|ignore|scrap|invalid(?:ated)?|not valid|no longer valid|delete|disregard|withdraw|void)\b/.test(clause)
      && /\b(?:cancel(?:led|ed)?)\b|\b(?:signals?|setups?|trades?|orders?|pending|limits?|entry|previous|last|buy|sell|it|this|that)\b/.test(clause)) {
      e = blank('CANCEL_SIGNAL');
    } else if (new RegExp(`(?:${TP}).*(?:\\bhit\\b|reached|done|achieved|smashed|completed|✅|✔|🎯)|(?:\\bhit\\b|reached|smashed)\\s+(?:our\\s+|the\\s+)?(?:${ORDINAL}\\s+)?(?:${TP})`).test(clause) ) {
      e = blank('TP_UPDATE');
      const n = clause.match(new RegExp(`(?:${TP})\\s*(?:number\\s*)?(\\d|one|two|three|four|five)\\b`))?.[1]
        ?? clause.match(/\b(first|second|third|fourth|fifth)\s+(?:target|tp|take)/)?.[1];
      const words = ['one', 'two', 'three', 'four', 'five', 'first', 'second', 'third', 'fourth', 'fifth'];
      e.target_reached = !n ? 1 : words.includes(n) ? (words.indexOf(n) % 5) + 1 : Number(n);
      if (!n) e.ambiguities.push('It does not say which target was reached.');
    } else if (new RegExp(`(?:${SL}).*\\bhit\\b|\\bhit\\s+(?:the\\s+|our\\s+)?(?:${SL})|stopped out`).test(clause)) {
      e = blank('CLOSE_TRADE');
      e.ambiguities.push('The message reports that the stop loss was hit.');
    } else if (/\b(?:close|book|take|secure|bank)\b.*(?:\bhalf\b|\bpartials?\b|\bquarter\b|\bsome\b|%|percent)/.test(clause) && !/\b(?:100\s*%|all)\b/.test(clause)) {
      e = blank('PARTIAL_CLOSE');
      e.close_percent = percent ? Number(percent[1]) : /\bhalf\b/.test(clause) ? 50 : /\bquarter\b/.test(clause) ? 25 : null;
      if (e.close_percent !== null && (e.close_percent <= 0 || e.close_percent > 100)) e.close_percent = null;
      if (e.close_percent === null) e.ambiguities.push('It does not say how much to close.');
    } else if (/\b(?:book|take|secure|bank)\b.*\bprofits?\b.*\b(?:now|here)\b/.test(clause) && !levels.targets.length) {
      e = blank('PARTIAL_CLOSE');
      e.ambiguities.push('It does not say how much to close.');
    } else if (/\b(?:closing|closed)\b/.test(clause) && (instruments.length || sides.length || /\b(?:all|everything|it|manually|here|trades?|positions?)\b/.test(clause)) && !/\b(?:closing price|market)\b/.test(clause)) {
      e = blank('CLOSE_TRADE');
      e.ambiguities.push('It reports closing a trade rather than telling you to.');
    } else if (/(?<!(?:candle|daily|weekly|hourly|hour|minute|1h|4h|h1|h4|m15|m5|15m|5m|market|markets|will|can|a)\s)\b(?:close|exit)\b(?!\s+(?:above|below|over|under|to|at the|in|of|candle|price))/.test(clause)
      && (/\b(?:close|exit)\b\s*(?:all|now|everything|full|fully|the|your|this|my|it|manually|here|trades?|positions?|buys?|sells?|longs?|shorts?|100\s*%)?\b/.test(clause) && (instruments.length || sides.length || /\b(?:all|now|everything|full|fully|it|manually|here|trades?|positions?|100\s*%)\b/.test(clause)))) {
      e = blank('CLOSE_TRADE');
    } else if (new RegExp(`(?:${SL}).*(?:${BE})|(?:${BE}).*(?:${SL})|\\b(?:mov(?:e|ing)|set|shift|go|make it|put)\\b.*(?:break\\s*-?\\s*even|risk\\s*-?\\s*free|\\bbe\\b)`).test(clause) && !levels.stop.length) {
      e = blank('SL_UPDATE');
      e.stop_to_breakeven = true;
    } else if (levels.stop.length) {
      e = blank('SL_UPDATE');
      e.stop_loss = levels.stop[0]!;
      e.ambiguities.push(...levels.ambiguities);
      if (levels.stop.length > 1) e.ambiguities.push(`Several stop loss prices are given: ${levels.stop.join(', ')}.`);
      if (levels.targets.length) found.push({ ...blank('TP_UPDATE'), take_profit: levels.targets });
    } else if (levels.targets.length) {
      e = blank('TP_UPDATE');
      e.take_profit = levels.targets;
      e.ambiguities.push(...levels.ambiguities);
    } else if (levels.entry.length && /\b(?:entry|enter)\b/.test(clause)) {
      e = blank('ENTRY_UPDATE');
      e.entry = { type: 'MARKET', min: Math.min(...levels.entry), max: Math.max(...levels.entry) };
      e.ambiguities.push(...levels.ambiguities);
      if (levels.entry.length > 2) e.ambiguities.push(`Several entry prices are given: ${levels.entry.join(', ')}.`);
    }
    if (!e) continue;
    if (['CLOSE_TRADE', 'PARTIAL_CLOSE'].includes(e.event_type) && levels.entry.length) e.ambiguities.push(`It names a price for closing: ${levels.entry.join(', ')}.`);
    if (CONDITIONAL.test(sentence)) e.ambiguities.push('The instruction depends on something happening first.');
    if (/\?|\b(?:might|maybe|could|consider|can)\b/.test(sentence)) e.ambiguities.push('The wording is conditional or uncertain.');
    found.push(e);
  }

  // Separate lines "SL 4316" and "TP 4330 / 4340" describe one new set of targets.
  const targets = found.filter((e) => e.event_type === 'TP_UPDATE' && e.take_profit.length);
  if (targets.length > 1) {
    targets[0]!.take_profit = unique(targets.flatMap((t) => t.take_profit));
    for (const t of targets.slice(1)) found.splice(found.indexOf(t), 1);
  }
  for (const e of found) {
    if (instruments.length === 1) e.instrument = instruments[0]!;
    else if (instruments.length > 1) e.ambiguities.push(`More than one instrument is mentioned: ${instruments.join(', ')}.`);
    if (sides.length === 1) e.direction = sides[0]!;
    finish(e);
  }
  return found;
}

/** True when a message the rules see as commentary mentions trading at all, so a second look is worthwhile. */
export function mentionsTrading(raw: string): boolean {
  const text = normalize(raw);
  return hasOtherScript(raw) || findInstruments(text).length > 0 || new RegExp(`\\b(?:buy|sell|long|short|enter|entry|close|closing|exit|cancel)\\b|${SL}|${TP}`).test(text);
}

export function extractWithRules(raw: string): ExtractedEvent[] {
  const events = readMessage(raw);
  if (!hasOtherScript(raw)) return events;
  if (events[0]!.event_type === 'COMMENTARY') return /\d/.test(raw) ? [{ ...blank('UNKNOWN'), extraction_confidence: 0.3 }] : events;
  return events.map((e) => ({ ...e, ambiguities: [...e.ambiguities, 'Part of the message is in a language the rules cannot read.'] }));
}

function readMessage(raw: string): ExtractedEvent[] {
  const text = normalize(raw);
  const directions = [...text.matchAll(DIRECTION)];
  const instruments = findInstruments(text);
  const levels = readLevels(text);
  const hasStop = levels.stop.length > 0 || levels.pips.has('stop');
  const hasTarget = levels.targets.length > 0 || levels.pips.has('targets');
  const past = PAST.test(text);

  if (directions.length) {
    const complete = hasStop && (levels.entry.length > 0 || hasTarget || /\bnow\b/.test(text));
    const uncertain = HEDGE.test(text) || NEGATED.test(text) || past;
    const first = text.split('\n')[0]!;
    const command = /^\W*(?:(?:hi|hey|ok|okay|guys|team|everyone|new|signal|trade|vip|alert|let's|lets|go|we)\W+)*(?:buy|sell|long|short)\b/.test(first)
      || new RegExp(`^\\W*(?:${findInstruments(first).map((m) => first.substr(m.index, m.length).replace(/[/&]/g, '\\$&')).join('|') || '(?!)'})\\W*(?:buy|sell|long|short)\\b`).test(first);
    const managing = /\b(?:close|exit|cancel(?:led|ed)?|move|ignore|delete|hit|reached|not valid|no longer valid)\b/.test(text) && !levels.entry.length;
    if (complete && !past && !(managing && !hasStop)) return splitSetups(text).map(readTrade);
    if (!uncertain && !managing && (instruments.length || levels.entry.length)
      && (/\b(?:now|market|instantly|immediately|cmp)\b/.test(text) || levels.entry.length > 0 && command || command && text.split(/\s+/).length <= 6)) {
      return splitSetups(text).map(readTrade);
    }
  }

  // A plan with a long and a short side is neither a trade nor an update until one side is triggered.
  const sides = new Set(directions.map((d) => (/buy|long/.test(d[0]) ? 'BUY' : 'SELL')));
  if (sides.size > 1 && HEDGE.test(text) && /\d/.test(text)) return [{ ...blank('UNKNOWN'), extraction_confidence: 0.3 }];

  if (!past) {
    const updates = readUpdates(text);
    if (updates.length) {
      // "Gold 4320, stop 4315, target 4330" in unknown wording may be a new trade, not two updates.
      const prices = updates.flatMap((u) => [u.entry?.min, u.entry?.max, u.stop_loss, ...u.take_profit]).filter((n) => n != null);
      const missed = prices.length ? [...numbersIn(text)].filter((n) => !prices.includes(n) && Math.abs(n / prices[0]! - 1) < 0.2 && !(prices[0]! < 20 && Number.isInteger(n))) : [];
      if (missed.length) for (const u of updates) u.ambiguities.push(`Not understood: ${missed.join(', ')}.`);
      return updates;
    }
  }

  // Looks like trading instructions, but does not fit any known form.
  const tradeWords = new RegExp(`\\b(?:buy|sell|long|short|enter|entry|close(?!\\s+(?:above|below|over|under))|exit)\\b|${SL}|${TP}`).test(text);
  const prices = levels.entry.length + levels.stop.length + levels.targets.length;
  if (tradeWords && prices && !past && !NEGATED.test(text)) {
    const e = blank('UNKNOWN');
    e.extraction_confidence = 0.3;
    return [e];
  }
  return [blank('COMMENTARY')];
}
