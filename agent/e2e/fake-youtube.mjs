// A stand-in for YouTube's official Data API, used only by the tests. It follows the published description of the few
// methods the agent uses. It proves our side of the exchange, not that the real service works.
import { createServer } from 'node:http';

export const KEY = `AIza${'Y'.repeat(35)}`;
export const PAT = `UC${'p'.repeat(22)}`;
export const MASTER = `UC${'b'.repeat(22)}`;
const CHANNELS = [{ id: PAT, handle: '@tradewithpat', title: 'Trade with Pat' }, { id: MASTER, handle: '@bullishbullmaster', title: 'Bullish Bull Master' }];

export async function startFakeYouTube(port = 0) {
  const state = { /** { id, title } while Pat is live. */ live: null, /** The same for the master. */ master: null, /** Whether the list of videos shows the stream. */ listed: true, /** An error reason, to make every request fail. */ fail: null, calls: [] };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), q = url.searchParams, send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (url.pathname === '/control') { let raw = ''; for await (const part of req) raw += part; Object.assign(state, JSON.parse(raw)); return send(200, {}); }
    state.calls.push(req.url);
    if (req.headers['x-goog-api-key'] !== KEY) return send(400, { error: { code: 400, errors: [{ reason: 'badRequest' }], details: [{ reason: 'API_KEY_INVALID' }] } });
    if (state.fail) return send(403, { error: { code: 403, errors: [{ reason: state.fail }] } });
    const of = { [PAT]: state.live, [MASTER]: state.master }, streams = [state.live, state.master].filter(Boolean), about = (c) => ({ title: c.title, description: 'A made-up channel for the tests' });
    if (url.pathname === '/channels') return send(200, { items: CHANNELS.filter((c) => c.id === q.get('id') || c.handle === q.get('forHandle')).map((c) => ({ id: c.id, snippet: about(c), contentDetails: { relatedPlaylists: { uploads: `UU${c.id.slice(2)}` } } })) });
    if (url.pathname === '/search' && q.get('type') === 'channel') return send(200, { items: CHANNELS.filter((c) => c.title.toLowerCase().includes(q.get('q').toLowerCase())).map((c) => ({ id: { channelId: c.id }, snippet: about(c) })) });
    if (url.pathname === '/search') return send(200, { items: of[q.get('channelId')] ? [{ id: { videoId: of[q.get('channelId')].id } }] : [] });
    if (url.pathname === '/playlistItems') { const now = of[`UC${q.get('playlistId').slice(2)}`]; return send(200, { items: [...(now && state.listed ? [now.id] : []), 'oldvideo001'].map((videoId) => ({ contentDetails: { videoId } })) }); }
    if (url.pathname === '/videos') return send(200, { items: q.get('id').split(',').flatMap((id) => { const now = streams.find((v) => v.id === id); return now ? [{ id, snippet: { title: now.title, liveBroadcastContent: 'live' } }] : id === 'oldvideo001' ? [{ id, snippet: { title: 'Old', liveBroadcastContent: 'none' } }] : []; }) });
    send(404, {});
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
