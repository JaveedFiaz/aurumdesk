import { audit } from '../audit.js';
import type { Bus } from '../bus.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { YouTubeApi, YouTubeError } from './api.js';
import { openKey, readYouTube, saveLive } from './store.js';

const EVERY_MS = 60_000;
/** The thorough search costs as much as a hundred usual questions, so it runs only every three hours. */
const SEARCH_EVERY = 180;

/** Watches whether the chosen channels are live. Each costs about 1,440 of the 10,000 free units a day, and one question more for all together. */
export class LiveWatch {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private unsubscribe = () => {};
  private round = 0;
  private stopped = false;
  private again = false;

  constructor(private readonly db: Db, private readonly bus: Bus, private readonly config: Config) {}

  start(): void {
    const run = () => {
      clearTimeout(this.timer);
      if (this.stopped) return;
      if (this.running) { this.again = true; return; }
      this.running = this.cycle().catch((e: Error) => console.error('[youtube]', e.message)).finally(() => {
        this.running = null;
        if (!this.stopped) this.timer = setTimeout(run, this.again ? 0 : EVERY_MS);
        this.again = false;
      });
    };
    this.unsubscribe = this.bus.subscribe((e) => { if (e.type === 'youtube') { this.round = 0; run(); } });
    run();
  }
  async stop(): Promise<void> { this.stopped = true; clearTimeout(this.timer); this.unsubscribe(); await this.running; }

  async cycle(): Promise<void> {
    const { secret, channels, live: before, status } = await readYouTube(this.db);
    if (!secret || !channels.length) return;
    const api = new YouTubeApi(openKey(secret, this.config), this.config.YOUTUBE_API_URL), now: typeof before = {};
    try {
      const own = new Map(await Promise.all(channels.map(async (c) => [c.id, [...(before[c.id] ? [before[c.id]!.videoId] : []), ...await api.newest(c.uploads)]] as const)));
      const found = await api.live([...own.values()].flat()), thorough = this.round++ % SEARCH_EVERY === 0;
      for (const c of channels) {
        const v = found.find((x) => own.get(c.id)!.includes(x.videoId)) ?? (thorough ? (await api.live(await api.searchLive(c.id)))[0] : undefined);
        if (v) now[c.id] = { ...v, since: before[c.id]?.videoId === v.videoId ? before[c.id]!.since : new Date().toISOString() };
      }
    } catch (e) {
      if (!(e instanceof YouTubeError)) throw e;
      await saveLive(this.db, 'DISCONNECTED', e.message, null);
      if (status !== 'DISCONNECTED') { this.bus.publish({ type: 'sources' }); await audit(this.db, this.bus, { level: 'WARN', category: 'SOURCE', event: 'YOUTUBE_PROBLEM', message: `The YouTube channels cannot be watched. ${e.message}` }); }
      return;
    }
    const names = channels.filter((c) => now[c.id]).map((c) => c.title);
    if (!(await saveLive(this.db, 'CONNECTED', names.length ? `Live: ${names.join(', ')}` : 'Nobody is live', now)).rowCount) return;
    let changed = status !== 'CONNECTED';
    for (const c of channels) {
      const [a, b] = [before[c.id], now[c.id]];
      if (a?.videoId === b?.videoId) continue;
      changed = true;
      if (b) await audit(this.db, this.bus, { category: 'SOURCE', event: 'YOUTUBE_LIVE', message: `${c.title} is live: ${b.title}${c.leads ? '. New trades from Telegram pause until the stream ends' : ''}`, data: { videoId: b.videoId } });
      else await audit(this.db, this.bus, { category: 'SOURCE', event: 'YOUTUBE_ENDED', message: `The stream of ${c.title} has ended${c.leads ? '. Telegram trades continue' : ''}` });
    }
    if (changed) this.bus.publish({ type: 'sources' });
  }
}
