import type { ChartPlan, ChartReading, ExtractedEvent } from '@agent/shared';
import { normalize } from '../signals/normalize.js';

const SIDE = { BUY: /\b(?:long|buy)\b/, SELL: /\b(?:short|sell)\b/ };
const CONDITION = /\b(?:re-?test|wait|active|activate|confirm\w*|cc|candle|close|break\w*|no trade)\b/;
export const FROM_PICTURE = 'Read from a picture. Compare it with the picture before you approve.';

/** One event for each box on the chart. A picture never gives a clear signal: a person always looks at it first. */
export function chartEvents(r: ChartReading): ExtractedEvent[] {
  return r.plans.map((p) => {
    const own = r.text.filter((t) => sideOf(t) === p.direction);
    const shared = r.text.filter((t) => sideOf(t) === null && CONDITION.test(normalize(t)));
    const doubts = [FROM_PICTURE];
    const conditions = [...own, ...shared];
    if (conditions.length) doubts.push(`Conditions on the chart: ${conditions.map((t) => `"${t}"`).join(', ')}.`);
    if (p.measured.length) doubts.push(`No printed price was found for the ${p.measured.map((m) => (m === 'stop' ? 'stop loss' : m)).join(', ')}. Measured from the drawing, so only approximate.`);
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
