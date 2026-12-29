import type { ChartPlan, ChartReading, ExtractedEvent } from '@agent/shared';
import { normalize } from '../signals/normalize.js';

const SIDE = { BUY: /\b(?:long|buy)\b/, SELL: /\b(?:short|sell)\b/ };
const CONDITION = /\b(?:re-?test|wait|active|activate|confirm\w*|cc|candle|close|break\w*|no trade)\b/;
export const FROM_PICTURE = 'Read from a picture. Compare it with the picture before you approve.';

const CONDITIONS = 'Conditions on the chart: ';
const onlyMeasured = (names: string[]) => `No printed price was found for the ${names.join(', ')}. Measured from the drawing, so only approximate.`;
/** What the retest rule already does, in the words traders write on charts. */
const RETEST_RULE = /\bno\s+re-?test\s*,?\s*(?:=\s*)?no\s+trade\b|\b(?:(?:wait(?:ing)?\s+for|needs?|with|a?fter|on)\s+)?(?:a\s+)?(?:re-?test(?:ing)?|cc|candle\s+clos(?:e|ing))\b|\bwait\s+for\s+activ\w*/g;
const PLAIN = new Set(['long', 'short', 'buy', 'sell', 'trade', 'entry', 'above', 'below', 'zone', 'area', 'limit', 'stop', 'target', 'and', 'or', 'at', 'the', 'to', 'from',
  'resistance', 'support', 'supply', 'demand', 'trendline', 'order', 'block', 'fvg', 'position', 'setup', 'price', 'level', 'sl', 'tp', 'gold', 'xauusd', 'xau', 'usd', 'btc', 'btcusd', 'bitcoin', 'loss', 'take', 'profit', 'then', 'm', 'h', 'min', 'tf', 'timeframe']);
/** True when the text on the chart asks for nothing but the retest rule. One word that is not known is enough for a no. */
export const onlyRetest = (text: string) => (normalize(text).replace(RETEST_RULE, ' ').match(/[\p{L}\p{M}]+/gu) ?? []).every((w) => PLAIN.has(w));
const OWN_WORDS = new Set([...PLAIN, 'targets', 'tps', 'rr', 'ratio', 'risk', 'reward', 'trade', 'trades', 'signal', 'signals', 'with', 'for', 'when', 'if', 'once', 'only', 'enter', 'break', 'breaks', 'breakout',
  'over', 'under', 'after', 'it', 'is', 'in', 'on', 'of', 'a', 'an', 'first', 'minute', 'minutes', 'chart', 'please', 'selling', 'buying', 'retested', 'stoploss', 'takeprofit', 'i', 'want', 'my', 's', 'l', 'points', 'pips', 'pts', 'x', 't', 'p']);
const OWN_RULE = /\b(?:a\s+|the\s+)?(?:\d+\s*(?:m|min|minutes?)\s+)?candle\s+(?:is\s+)?clos(?:e|es|ed|ing)\b|\bprice\s+(?:comes?|goes)\s+back\b|\bre-?tests\b/g;
/** The same for a plan the owner writes themselves. "If a candle closes below" is that rule too. "If the news is good" is not. */
export const unknownWords = (text: string) => [...new Set((normalize(text).replace(RETEST_RULE, ' ').replace(OWN_RULE, ' ').match(/[\p{L}\p{M}]+/gu) ?? []).filter((w) => !OWN_WORDS.has(w)))];
/** The doubts that remain about a trade on a picture when the owner sent it to be traded with the retest rule. */
export const doubtsOfOwnPicture = (doubts: string[], caption = '', ownStop = false): string[] => [
  // With a stop distance of the owner's own, the stop on the picture is not used, so it need not be exact.
  ...doubts.filter((d) => d !== FROM_PICTURE && !(ownStop && d === onlyMeasured(['stop loss'])) && !(d.startsWith(CONDITIONS) && onlyRetest(d.slice(CONDITIONS.length)))),
  // The trade is the chart's, so words of the caption that were not used may be a condition.
  ...(doubts.includes(FROM_PICTURE) && !onlyRetest(caption) ? [`Your text may hold a condition: "${caption.trim().slice(0, 200)}".`] : []),
];

/** One event for each box on the chart. A person looks at it first, unless the owner chose otherwise for their own pictures. */
export function chartEvents(r: ChartReading): ExtractedEvent[] {
  return r.plans.map((p) => {
    const own = r.text.filter((t) => sideOf(t) === p.direction);
    const shared = r.text.filter((t) => sideOf(t) === null && CONDITION.test(normalize(t)));
    const doubts = [FROM_PICTURE];
    const conditions = [...own, ...shared];
    if (conditions.length) doubts.push(`${CONDITIONS}${conditions.map((t) => `"${t}"`).join(', ')}.`);
    if (p.measured.length) doubts.push(onlyMeasured(p.measured.map((m) => (m === 'stop' ? 'stop loss' : m))));
    const written = levelsIn(own);
    if (written.length && Math.min(...written.map((w) => Math.abs(w - p.entry))) > Math.abs(p.target - p.entry) * 0.25) doubts.push(`The text says ${written.join(' / ')}, but the box is drawn at ${p.entry}.`);
    const type = entryType(p, r.price, own);
    if (!type) doubts.push('The current price could not be read, so check the entry type.');
    return {
      event_type: 'NEW_TRADE', instrument: r.instrument, direction: p.direction, entry: { type: type ?? 'MARKET', min: p.entry, max: p.entry },
      stop_loss: p.stop, stop_to_breakeven: false, take_profit: [p.target], target_reached: null, close_percent: null, timeframe: r.timeframe,
      extraction_confidence: p.measured.length ? 0.7 : 0.95, ambiguities: doubts,
    };
  });
}

function sideOf(text: string): 'BUY' | 'SELL' | null {
  const t = normalize(text);
  const [buy, sell] = [SIDE.BUY.test(t), SIDE.SELL.test(t)];
  return buy === sell ? null : buy ? 'BUY' : 'SELL';
}

const levelsIn = (lines: string[]) => lines.flatMap((t) => [...normalize(t).matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]))).filter((n) => n > 0);

/** An entry the price must rise or fall through is a stop order; one it must come back to is a limit order. */
function entryType(p: ChartPlan, price: number | null, own: string[]): 'STOP' | 'LIMIT' | null {
  if (price !== null) return (p.direction === 'BUY') === (p.entry > price) ? 'STOP' : 'LIMIT';
  return own.some((t) => (p.direction === 'BUY' ? /\babove\b/ : /\bbelow\b/).test(normalize(t))) ? 'STOP' : null;
}

/**
 * Joins what the caption and the chart say. Agreeing values stay as they are, missing
 * ones are filled in, and a difference is always a question for a person.
 */
export function withChart(caption: ExtractedEvent[], chart: ExtractedEvent[]): ExtractedEvent[] {
  if (!chart.length) return caption;
  if (caption.every((e) => e.event_type === 'COMMENTARY')) return chart;
  // An unclear caption may hold a condition or a correction, so its trades are never taken as they are.
  if (caption.every((e) => e.event_type === 'COMMENTARY' || e.event_type === 'UNKNOWN')) return chart.map((c) => add(c, 'The text sent with the picture was not understood.'));
  if (caption.length > 1) return caption.map((e) => (e.event_type === 'NEW_TRADE' ? add(e, 'The attached chart also shows a trade.') : e));
  const e = caption[0]!;
  // A chart sent with "book profit" illustrates the trade that is already known.
  if (e.event_type !== 'NEW_TRADE') return caption;
  const c = chart.find((x) => x.direction === e.direction) ?? (e.direction === null && chart.length === 1 ? chart[0] : undefined);
  if (!c) return [add(e, `The chart shows ${chart.map((x) => (x.direction === 'BUY' ? 'a buy' : 'a sell')).join(' and ')}, which does not match the text.`)];

  const doubts: string[] = [];
  const size = Math.abs(c.take_profit[0]! - c.stop_loss!);
  const near = (a: number, b: number) => Math.abs(a - b) <= size * 0.05;
  if (e.instrument && c.instrument && e.instrument !== c.instrument) doubts.push(`The text says ${e.instrument}, but the chart shows ${c.instrument}.`);
  const entry = c.entry!.min!;
  if (e.entry && e.entry.min !== null && e.entry.max !== null && !(entry >= e.entry.min - size * 0.05 && entry <= e.entry.max + size * 0.05)) doubts.push(`The text and the chart give different entries: ${e.entry.min} and ${entry}.`);
  if (e.stop_loss !== null && !near(e.stop_loss, c.stop_loss!)) doubts.push(`The text and the chart give different stop losses: ${e.stop_loss} and ${c.stop_loss}.`);
  if (e.take_profit.length && !e.take_profit.some((t) => near(t, c.take_profit[0]!))) doubts.push(`The text and the chart give different targets: ${e.take_profit.join(', ')} and ${c.take_profit[0]}.`);
  const filled = !e.instrument || !e.direction || !e.entry || e.stop_loss === null || !e.take_profit.length;
  return [{
    ...e, instrument: e.instrument ?? c.instrument, direction: e.direction ?? c.direction, entry: e.entry ?? c.entry, stop_loss: e.stop_loss ?? c.stop_loss,
    take_profit: e.take_profit.length ? e.take_profit : c.take_profit, timeframe: e.timeframe ?? c.timeframe,
    ambiguities: [...new Set([...e.ambiguities, ...(filled ? c.ambiguities : c.ambiguities.filter((a) => a.startsWith('Conditions'))), ...doubts])],
  }];
}
const add = (e: ExtractedEvent, doubt: string): ExtractedEvent => ({ ...e, ambiguities: [...e.ambiguities, doubt] });
