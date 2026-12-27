import { z } from 'zod';

export class YouTubeError extends Error {}

/** YouTube's official Data API. The agent asks only which videos a channel has and whether one is live. It never loads a video. */
export class YouTubeApi {
  constructor(private readonly key: string, private readonly base: string) {}

  private async get<T>(path: string, query: Record<string, string>, schema: z.ZodType<T>): Promise<T[]> {
    let res: Response;
    // The key travels in a header, so it never appears in an address or a log.
    try { res = await fetch(`${this.base}/${path}?${new URLSearchParams(query)}`, { headers: { 'x-goog-api-key': this.key }, signal: AbortSignal.timeout(15_000) }); }
    catch { throw new YouTubeError('YouTube is not reachable.'); }
    const data = await res.json().catch(() => null) as { error?: { errors?: { reason?: string }[]; details?: { reason?: string }[] }; items?: unknown } | null;
    if (!res.ok) {
      const why = [...(data?.error?.errors ?? []), ...(data?.error?.details ?? [])].map((e) => e.reason).join(' ');
      if (/quota|rateLimit/i.test(why)) throw new YouTubeError('The free daily allowance of the YouTube key is used up. It starts again at midnight Pacific time.');
      if (/accessNotConfigured|SERVICE_DISABLED/i.test(why)) throw new YouTubeError('Switch on "YouTube Data API v3" for this key in Google Cloud.');
      if (res.status === 400 || res.status === 401 || res.status === 403) throw new YouTubeError('YouTube did not accept the key.');
      if (res.status === 404) return [];
      throw new YouTubeError(`YouTube answered with an error (${res.status}).`);
    }
    const parsed = z.array(schema).safeParse(data?.items ?? []);
    if (!parsed.success) throw new YouTubeError('YouTube answered in an unknown form.');
    return parsed.data;
  }

  async check(): Promise<void> { await this.get('videos', { part: 'id', id: 'dQw4w9WgXcQ' }, z.unknown()); }

  async findChannels(name: string): Promise<{ id: string; title: string; about: string }[]> {
    const snippet = z.object({ title: z.string(), description: z.string().default('') });
    const id = /(?:^|\/channel\/)(UC[\w-]{22})(?:$|[/?])/.exec(name)?.[1], handle = /(?:^|youtube\.com\/)(@[^\s/?]{2,60})/i.exec(name)?.[1];
    if (id || handle) return (await this.get('channels', { part: 'snippet', ...(id ? { id } : { forHandle: handle! }) }, z.object({ id: z.string(), snippet }))).map((c) => ({ id: c.id, title: c.snippet.title, about: c.snippet.description.slice(0, 160) }));
    return (await this.get('search', { part: 'snippet', type: 'channel', maxResults: '6', q: name }, z.object({ id: z.object({ channelId: z.string() }), snippet }))).map((c) => ({ id: c.id.channelId, title: c.snippet.title, about: c.snippet.description.slice(0, 160) }));
  }

  async channel(id: string): Promise<{ id: string; title: string; uploads: string } | null> {
    const [c] = await this.get('channels', { part: 'snippet,contentDetails', id }, z.object({ id: z.string(), snippet: z.object({ title: z.string() }), contentDetails: z.object({ relatedPlaylists: z.object({ uploads: z.string() }) }) }));
    return c ? { id: c.id, title: c.snippet.title, uploads: c.contentDetails.relatedPlaylists.uploads } : null;
  }

  async newest(playlist: string): Promise<string[]> {
    return (await this.get('playlistItems', { part: 'contentDetails', playlistId: playlist, maxResults: '10' }, z.object({ contentDetails: z.object({ videoId: z.string() }) }))).map((v) => v.contentDetails.videoId);
  }
  /** Finds a stream the list of videos does not show yet. Costs far more of the allowance. */
  async searchLive(channelId: string): Promise<string[]> {
    return (await this.get('search', { part: 'id', channelId, eventType: 'live', type: 'video' }, z.object({ id: z.object({ videoId: z.string() }) }))).map((v) => v.id.videoId);
  }
  async live(ids: string[]): Promise<{ videoId: string; title: string }[]> {
    if (!ids.length) return [];
    const list = await this.get('videos', { part: 'snippet', id: [...new Set(ids)].slice(0, 50).join(','), maxResults: '50' }, z.object({ id: z.string(), snippet: z.object({ title: z.string(), liveBroadcastContent: z.string().default('none') }) }));
    return list.filter((v) => v.snippet.liveBroadcastContent === 'live').map((v) => ({ videoId: v.id, title: v.snippet.title }));
  }
}
