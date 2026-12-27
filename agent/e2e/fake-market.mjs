// Stands in for Binance's public market data. Prices follow a fixed curve, so tests never depend on the market.
import http from 'node:http';

const BASE = { PAXGUSDT: 4320, BTCUSDT: 60000, ETHUSDT: 2400, EURUSDT: 1.085, SOLUSDT: 140, BNBUSDT: 610, XRPUSDT: 0.6, ADAUSDT: 0.4 };
const STEP = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };

export function startFakeMarket(port = 0) {
  const state = { requests: [], broken: false, gold: 4318, bitcoin: 60050 };
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/public-quotes/')) {
      if (state.broken) { res.statusCode = 503; return res.end(); }
      const gold = state.goldOnce ?? state.gold;
      state.goldOnce = undefined;
      return res.end(JSON.stringify([{ ts: state.goldAt ?? Date.now(), spreadProfilePrices: [{ bid: gold - 0.2, ask: gold + 0.2 }] }]));
    }
    if (req.url.startsWith('/api/v3/ticker/bookTicker')) return res.end(JSON.stringify({ symbol: 'BTCUSDT', bidPrice: String(state.bitcoin - 1), askPrice: String(state.bitcoin + 1) }));
    state.requests.push(req.url);
    const q = new URL(req.url, 'http://x').searchParams;
    const base = BASE[q.get('symbol')], step = STEP[q.get('interval')], shift = Object.keys(BASE).indexOf(q.get('symbol'));
    if (state.broken || !base || !step) { res.statusCode = 400; return res.end('{"code":-1121,"msg":"Invalid symbol."}'); }
    const now = Math.floor(Date.now() / step), last = Math.min(now, Math.floor(Number(q.get('endTime') ?? Infinity) / step)), n = Number(q.get('limit'));
    const at = (i) => base * (1 + 0.004 * Math.sin((i + shift * 9) / 13) + 0.0012 * Math.sin(i * 1.7 + shift));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(Array.from({ length: n }, (_, k) => {
      const i = last - n + 1 + k, o = at(i - 1), c = i === now ? at(i) * (1 + 0.0004 * Math.sin(Date.now() / 1500)) : at(i);
      return [i * step, o, Math.max(o, c) * 1.0004, Math.min(o, c) * 0.9996, c, 10 + 8 * Math.abs(Math.sin(i))].map((v, j) => (j ? v.toFixed(6) : v)).concat(i * step + step - 1, '0', 1, '0', '0', '0');
    })));
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, state, close: () => server.close() })));
}
