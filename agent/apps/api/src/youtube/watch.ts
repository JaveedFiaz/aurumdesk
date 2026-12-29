import { randomUUID } from 'node:crypto';
import type { ChartPlan, ChartReading, ExtractedEvent, StreamAnswer, StreamChannel } from '@agent/shared';
import type { SignalEngine } from '../signals/engine.js';
import { extractWithRules } from '../signals/rules.js';
import { chartStates, isEntering, isInstruction, isOrder, sideOf, spokenToEnglish, type ChartState, type Side } from '../signals/speech.js';

/** Whether a box is on the screen now, and whether the agent knows its prices already. */
export type Drawn = 'NO' | 'READ' | 'NEW';
export type Stream = Pick<StreamChannel, 'id' | 'title' | 'market' | 'auto'>;
/** Someone announced a trade: by voice, or by writing that it is active. */
interface Entry { by: 'VOICE' | 'CHART'; original: string; english: string; side: Side; until: number }

const same = (a: ChartPlan, b: ChartPlan) => {
  const room = Math.abs(a.target - a.stop) * 0.03;
  return a.direction === b.direction && (['entry', 'stop', 'target'] as const).every((k) => Math.abs(a[k] - b[k]) <= room);
};
const words = (p: ChartPlan) => `${p.direction === 'BUY' ? 'Buy' : 'Sell'} ${p.entry}, stop ${p.stop}, target ${p.target}`;
const JOIN_MS = 30_000, REPEAT_MS = 180_000, KEEP_MS = 12 * 3_600_000;
/** A box counts this long after it left the screen, and an entry waits this long for a box that is still being read. */
const BOX_MS = 180_000, WAIT_MS = 45_000;

/**
 * Follows one stream that the owner watches and shares with the agent. The speaker decides: a drawn box alone is never
 * a trade, because many are drawn and not taken. The box gives the prices once the speaker says that they enter, or
 * writes on the chart that the trade is active.
 */
export class StreamWatch {
  private box: { chart: ChartReading; picture: Buffer; at: number } | null = null;
  private states: ChartState[] = [];
  /** Boxes that were on the screen before their trade became active. */
  private known: { plan: ChartPlan; waited: boolean }[] = [];
  private taken: { plan: ChartPlan; at: number }[] = [];
  private waiting: Entry | null = null;
  private late: NodeJS.Timeout | undefined;
  private said: { text: string; at: number }[] = [];
  private sent = new Map<string, number>();

  constructor(private readonly engine: SignalEngine, private readonly wake: () => void, public stream: Stream) {}
  close(): void { clearTimeout(this.late); }

  /** The prices and words of a chart with boxes, read by the owner's browser. */
  async look(chart: ChartReading, picture: Buffer): Promise<StreamAnswer> {
    this.box = { chart, picture, at: Date.now() };
    const entry = this.waiting;
    if (entry && entry.until > Date.now() && this.planFor(entry.side)) return this.answer((await this.enter(entry)) ? 'SIGNAL' : 'KNOWN');
    return this.read(chart.text);
  }

  /** The words on a chart whose boxes have not changed. */
  async read(text: string[]): Promise<StreamAnswer> {
    if (!this.box) return { state: 'NOTHING', text: '' };
    this.box.at = Date.now();
    this.states = chartStates(text);
    const { plans } = this.box.chart, fresh = plans.filter((p) => !this.known.some((k) => same(k.plan, p)));
    let result: StreamAnswer['state'] = 'DRAWN', note = '';
    for (const s of this.states.filter((x) => x.state === 'ACTIVE')) {
      const plan = this.planFor(s.side);
      if (!plan) { result = 'WAITING'; note = `"${s.line}" is written on the chart, but not for which box.`; continue; }
      if (this.isTaken(plan)) { if (result === 'DRAWN') result = 'KNOWN'; continue; }
      if (await this.enter({ by: 'CHART', original: s.line, english: `${plan.direction.toLowerCase()} now`, side: plan.direction, until: 0 })) result = 'SIGNAL';
    }
    for (const plan of fresh) this.known.push({ plan, waited: this.stateOf(plan) !== 'ACTIVE' });
    this.known = this.known.slice(-30);
    return note ? { state: result, text: note } : this.answer(result);
  }
  private answer(state: StreamAnswer['state']): StreamAnswer {
    const status = this.states.map((s) => s.line).join(', ');
    return { state, text: `${this.box!.chart.plans.map(words).join('; ')}${status ? `. Written: ${status}` : ''}` };
  }

  async hear(text: string, drawn: Drawn = 'NO'): Promise<StreamAnswer & { english: string }> {
    const now = Date.now();
    if (this.box && drawn === 'READ') this.box.at = now;
    if (this.box && (drawn === 'NEW' || now - this.box.at > BOX_MS)) { this.box = null; this.states = []; }
    // One instruction may be spread over two passages.
    this.said = [...this.said.filter((s) => now - s.at < JOIN_MS), { text, at: now }];
    const english = spokenToEnglish(text), read = (original: string) => { const e = spokenToEnglish(original), events = extractWithRules(e); return { original, english: e, events, trade: isEntering(e) || isOrder(e, events) }; };
    let heard = read(text);
    if (this.said.length > 1 && !heard.trade) { const joined = read(this.said.map((s) => s.text).join('. ')); if (joined.trade || !isInstruction(heard.events)) heard = joined; }
    const answer = (state: StreamAnswer['state'], t = heard.english) => ({ state, text: t, english });

    if (heard.trade) {
      const entry: Entry = { by: 'VOICE', original: heard.original, english: heard.english, side: sideOf(heard.english), until: now + WAIT_MS }, own = heard.events.some((e) => e.event_type === 'NEW_TRADE' && e.stop_loss !== null);
      this.said = [];
      if (own || this.planFor(entry.side) || (entry.side && drawn !== 'NEW')) {
        const open = !own && !this.planFor(entry.side);
        return (await this.enter(entry)) ? { ...answer('SIGNAL'), ...(open && { text: NO_STOP }) } : answer('KNOWN');
      }
      this.waiting = entry;
      clearTimeout(this.late);
      // Nothing is lost when the box cannot be read: the words then become a signal by themselves.
      if (entry.side) { this.late = setTimeout(() => { if (this.waiting === entry) this.enter(entry).catch((e: Error) => console.error('[stream]', e.message)); }, WAIT_MS); this.late.unref(); }
      return answer('WAITING', drawn === 'NEW' ? 'An entry was announced. Reading the box for its prices.' : this.box ? 'An entry was announced, but not for which of the boxes.' : 'An entry was announced, but not whether it is a buy or a sell.');
    }
    // Changes to a trade that runs already, such as closing it. A new trade that is only talked about stays out.
    const updates = heard.events.filter((e) => e.event_type !== 'NEW_TRADE');
    if (!isInstruction(updates) || heard.events.length !== updates.length) return answer('NOTHING', '');
    if (!this.isNew(JSON.stringify(updates.map((e) => [e.event_type, e.instrument, e.direction, e.stop_loss, e.take_profit, e.close_percent])))) return answer('KNOWN');
    this.said = [];
    await this.store({ text: heard.original, spoken: heard.english, doubts: [HEARD(heard.english)] });
    return answer('SIGNAL');
  }

  /** The box that is meant: the one with this direction, or the only one there is. */
  private planFor(side: Side): ChartPlan | null {
    const plans = (this.box?.chart.plans ?? []).filter((p) => !side || p.direction === side);
    return plans.length === 1 ? plans[0]! : null;
  }
  private stateOf(plan: ChartPlan): ChartState['state'] | null {
    const own = this.states.filter((s) => s.side === plan.direction), all = own.length ? own : this.states.filter((s) => s.side === null);
    return all.find((s) => s.state === 'ACTIVE')?.state ?? all[0]?.state ?? null;
  }
  private isTaken(plan: ChartPlan): boolean {
    this.taken = this.taken.filter((t) => Date.now() - t.at < KEEP_MS);
    return this.taken.some((t) => same(t.plan, plan));
  }
  private isNew(key: string): boolean {
    const now = Date.now(), before = this.sent.get(key);
    for (const [k, at] of this.sent) if (now - at > REPEAT_MS) this.sent.delete(k);
    this.sent.set(key, now);
    return before === undefined || now - before > REPEAT_MS;
  }

  /** False when this trade was already sent. */
  private async enter({ by, original, english, side }: Entry): Promise<boolean> {
    this.waiting = null;
    clearTimeout(this.late);
    const spoken = extractWithRules(english).find((e): e is ExtractedEvent => e.event_type === 'NEW_TRADE'), plan = this.planFor(side), box = this.box;
    if (plan ? this.isTaken(plan) : !this.isNew(JSON.stringify(['ENTER', side, spoken?.instrument ?? null, spoken?.stop_loss ?? null, spoken?.take_profit ?? []]))) return false;
    const doubts = [by === 'VOICE' ? HEARD(english) : `Written on the chart in a live stream: "${original}".`];
    if (!plan || !box) {
      if (box) doubts.push(`The box on the chart shows something else: ${box.chart.plans.map(words).join('; ')}.`);
      await this.store({ text: original, spoken: english, doubts });
      return true;
    }
    this.taken.push({ plan, at: Date.now() });
    const before = this.known.find((k) => same(k.plan, plan)), sure: string[] = [];
    // The chart may be some seconds behind the voice, but a trade that says "wait" is worth a look.
    if (by === 'VOICE' && this.stateOf(plan) === 'WAIT') sure.push(`The chart still says "${this.states.find((s) => s.state === 'WAIT')!.line}".`);
    if (by === 'CHART' && !before?.waited) sure.push('It was already active when the agent first saw it, so the price may have moved on.');
    // Without asking only when nothing is left to guess: the direction is known and every price is printed on the chart.
    const trusted = this.stream.auto && side !== null && !plan.measured.length && box.chart.instrument !== null && !sure.length;
    await this.store({ text: original, spoken: english, picture: box.picture, media: { type: 'photo' }, chart: { ...box.chart, plans: [plan] }, ...(trusted ? { trusted } : { doubts: [...doubts, ...sure] }) });
    return true;
  }

  private async store(m: Pick<Parameters<SignalEngine['ingest']>[0], 'text' | 'spoken' | 'picture' | 'media' | 'chart' | 'trusted' | 'doubts'>): Promise<void> {
    const { id, title, market } = this.stream;
    await this.engine.ingest({ source: 'YOUTUBE', channelId: id, channel: title, externalId: randomUUID(), occurredAt: new Date(), ...(market && { market }), ...m });
    this.wake();
  }
}
const NO_STOP = 'No stop was said and no matching box is drawn, so this cannot be traded yet. A stop said in the next minutes is added to it.';
const HEARD = (english: string) => `Heard in a live stream, understood as "${english.slice(0, 400)}". Speech is easily misheard, so check every price.`;
