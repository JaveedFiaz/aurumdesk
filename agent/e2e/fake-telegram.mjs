// A stand-in for Telegram, used only by the tests. It follows the documented behaviour of the few methods the
// agent uses. It proves our side of the exchange, not that the real service works.
import { createServer } from 'node:http';

export const TOKEN = `123456:${'T'.repeat(35)}`;
const BOT = { id: 123456, is_bot: true, first_name: 'Agent', username: 'agent_test_bot' };

export async function startFakeTelegram(port = 0) {
  const state = {
    updates: [], nextId: 1000, webhook: '', members: {},
    /** Set to an HTTP status to make every request fail. */
    fail: 0,
    calls: [],
    push(update) { const u = { update_id: state.nextId++, ...update }; state.updates.push(u); return u; },
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) : {};
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    const error = (code, description, parameters) => send(code, { ok: false, error_code: code, description, ...(parameters && { parameters }) });
    if (req.url === '/control') { for (const u of body.updates ?? []) state.push(u); Object.assign(state.members, body.members); return send(200, { ok: true }); }
    const [, token, method] = /^\/bot([^/]+)\/(\w+)$/.exec(req.url) ?? [];
    state.calls.push({ method, body });
    if (token !== TOKEN) return error(401, 'Unauthorized');
    if (state.fail) return error(state.fail, 'Failure', state.fail === 429 ? { retry_after: 7 } : undefined);
    if (method === 'getMe') return send(200, { ok: true, result: BOT });
    if (method === 'getWebhookInfo') return send(200, { ok: true, result: { url: state.webhook } });
    if (method === 'getChatMember') return state.members[body.chat_id] ? send(200, { ok: true, result: { status: state.members[body.chat_id] } }) : error(400, 'Bad Request: member list is inaccessible');
    if (method === 'getUpdates') {
      if (body.offset !== undefined) state.updates = state.updates.filter((u) => u.update_id >= body.offset);
      for (let waited = 0; !state.updates.length && waited < (body.timeout ?? 0) * 1000 && !res.destroyed; waited += 50) await sleep(50);
      return send(200, { ok: true, result: state.updates.slice(0, 100) });
    }
    return error(404, 'Not Found');
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
