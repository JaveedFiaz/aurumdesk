import type { ChartReading, ExtractedEvent } from '@agent/shared';
import { readChart, smallCopy, type PictureType } from '../chart/read.js';
import type { TextReader } from '../chart/ocr.js';
import { chartEvents, FROM_PICTURE, withChart } from '../chart/signal.js';
import { AiError, extractWithAi, readPictureWithAi, type AiOptions } from './ai.js';
import { hasOtherScript } from './normalize.js';
import { extractWithRules, mentionsTrading } from './rules.js';

export interface Extraction { extractor: string; events: ExtractedEvent[]; aiError?: string; chart?: ChartReading }

/**
 * Rules first. The AI is asked only when the rules are unsure or saw nothing in a
 * message about trading. It can fill gaps, but it cannot clear a doubt the rules
 * raised: that is always left to a person. The exception is a message in another
 * script, which the rules cannot read at all.
 */
export async function extract(text: string, ai: AiOptions | null): Promise<Extraction> {
  const rules = extractWithRules(text);
  const understood = rules.every((e) => e.event_type !== 'UNKNOWN' && e.event_type !== 'COMMENTARY');
  const clear = understood && rules.every((e) => !e.ambiguities.length);
  if (!ai || clear || (!understood && !mentionsTrading(text))) return { extractor: 'rules', events: rules };

  let answer: ExtractedEvent[];
  try {
    answer = await extractWithAi(text, ai);
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    return { extractor: 'rules', events: rules, aiError: e.message };
  }
  const extractor = `rules + ${ai.model}`;
  if (!understood || hasOtherScript(text)) return { extractor, events: answer };
  return { extractor, events: combine(rules, answer) };
}

/**
 * Reads the caption and the picture. The chart is measured on this computer first. The AI
 * is asked only when that left something open, and can never overrule what was measured.
 */
export async function extractPicture(picture: { bytes: Buffer; type: PictureType }, caption: string, reader: TextReader, ai: AiOptions | null, known?: ChartReading): Promise<Extraction> {
  const words = await extract(caption, ai);
  let chart: ChartReading;
  try {
    chart = known ?? await readChart(picture.bytes, reader);
  } catch (e) {
    console.error('[chart]', e);
    chart = { instrument: null, timeframe: null, price: null, text: [], plans: [], problem: 'The picture could not be processed.' };
  }
  let drawn = chartEvents(chart);
  let extractor = words.extractor === 'rules' ? 'rules + chart reader' : `${words.extractor} + chart reader`;
  let aiError = words.aiError;
  const complete = drawn.length > 0 && chart.instrument !== null && chart.plans.every((p) => !p.measured.length);
  const promising = drawn.length > 0 || mentionsTrading(chart.text.join('\n')) || mentionsTrading(caption);
  if (ai && !complete && promising) {
    try {
      const seen = (await readPictureWithAi(await smallCopy(picture.bytes), caption, ai)).filter((e) => e.event_type === 'NEW_TRADE');
      drawn = compareReadings(drawn, seen);
      if (!extractor.includes(ai.model)) extractor += ` + ${ai.model}`;
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      aiError = e.message;
    }
  }
  return { extractor, events: withChart(words.events, drawn), chart, ...(aiError && { aiError }) };
}

function compareReadings(measured: ExtractedEvent[], seen: ExtractedEvent[]): ExtractedEvent[] {
  if (!measured.length) return seen.map((e) => ({ ...e, ambiguities: [...new Set([FROM_PICTURE, 'Only the AI could read this chart, so its prices were not checked by measuring.', ...e.ambiguities])] }));
  return measured.map((m) => {
    const a = seen.find((e) => e.direction === m.direction);
    if (!a) return { ...m, ambiguities: [...m.ambiguities, 'The AI did not see this trade on the chart.'] };
    const tolerance = Math.abs(m.take_profit[0]! - m.stop_loss!) * 0.03;
    const pairs: [string, number | null | undefined, number | null | undefined][] = [['entry', m.entry?.min, a.entry?.min], ['stop loss', m.stop_loss, a.stop_loss], ['target', m.take_profit[0], a.take_profit[0]]];
    const conflicts = pairs.filter(([, x, y]) => x != null && y != null && Math.abs(x - y) > tolerance).map(([name, x, y]) => `The AI read a different ${name}: ${y} instead of ${x}.`);
    if (m.instrument && a.instrument && m.instrument !== a.instrument) conflicts.push(`The AI read the instrument as ${a.instrument}.`);
    return { ...m, instrument: m.instrument ?? a.instrument, ambiguities: [...m.ambiguities, ...conflicts] };
  });
}

const NAMES = { instrument: 'instrument', direction: 'direction', stop_loss: 'stop loss' } as const;

function combine(rules: ExtractedEvent[], ai: ExtractedEvent[]): ExtractedEvent[] {
  const sameShape = rules.length === ai.length && rules.every((r, i) => r.event_type === ai[i]!.event_type);
  if (!sameShape) {
    const seen = ai.map((e) => e.event_type.toLowerCase().replaceAll('_', ' ')).join(', ');
    return rules.map((r) => ({ ...r, ambiguities: [...r.ambiguities, `The AI read this message differently: ${seen}.`] }));
  }
  return rules.map((r, i) => {
    const a = ai[i]!;
    const conflicts = (Object.keys(NAMES) as (keyof typeof NAMES)[])
      .filter((k) => r[k] !== null && a[k] !== null && r[k] !== a[k])
      .map((k) => `The rules and the AI disagree about the ${NAMES[k]}: ${r[k]} or ${a[k]}.`);
    return {
      ...r,
      instrument: r.instrument ?? a.instrument,
      direction: r.direction ?? a.direction,
      entry: r.entry ?? a.entry,
      stop_loss: r.stop_loss ?? a.stop_loss,
      take_profit: r.take_profit.length ? r.take_profit : a.take_profit,
      close_percent: r.close_percent ?? a.close_percent,
      timeframe: r.timeframe ?? a.timeframe,
      ambiguities: [...new Set([...r.ambiguities, ...conflicts, ...a.ambiguities])],
    };
  });
}
