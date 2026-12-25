import type { ExtractedEvent } from '@agent/shared';
import { AiError, extractWithAi, type AiOptions } from './ai.js';
import { hasOtherScript } from './normalize.js';
import { extractWithRules, mentionsTrading } from './rules.js';

export interface Extraction { extractor: string; events: ExtractedEvent[]; aiError?: string }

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
