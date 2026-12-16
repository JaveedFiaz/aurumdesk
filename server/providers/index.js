import { createBinance } from './binance.js';
import { createTwelveData } from './twelvedata.js';
import { createDemo } from './demo.js';
import { createOanda } from './oanda.js';
import { createYahoo } from './yahoo.js';

export function createProvider(env = process.env) {
  const name = (env.PROVIDER || 'binance').toLowerCase();
  if (name === 'binance') {
    return createBinance({ base: env.BINANCE_BASE || undefined, symbol: env.BINANCE_SYMBOL || undefined });
  }
  if (name === 'twelvedata') {
    return createTwelveData({ apiKey: env.TWELVEDATA_API_KEY, symbol: env.TWELVEDATA_SYMBOL || undefined });
  }
  if (name === 'oanda') {
    return createOanda({ apiKey: env.OANDA_API_KEY, instrument: env.OANDA_INSTRUMENT || undefined, env: env.OANDA_ENV || undefined });
  }
  if (name === 'demo') return createDemo();
  throw new Error(`Unknown PROVIDER "${name}". Use binance, oanda, twelvedata or demo.`);
}

// Order flow (taker volume, big trades, order book) needs an exchange feed.
// Gold has none for free, so PAXG on Binance stands in unless the main feed has its own.
export function createFlowProvider(env = process.env, main) {
  if (main?.fetchTrades) return main;
  const name = (env.FLOW_PROVIDER || 'binance').toLowerCase();
  if (name === 'none') return null;
  if (name === 'binance') return createBinance({ base: env.BINANCE_BASE || undefined, symbol: env.BINANCE_SYMBOL || undefined });
  throw new Error(`Unknown FLOW_PROVIDER "${name}". Use binance or none.`);
}

// A provider with every price multiplied by k (the demo feed reused for a second market).
function scaled(p, k, label) {
  const c = (x) => ({ ...x, open: x.open * k, high: x.high * k, low: x.low * k, close: x.close * k });
  const l = (x) => ({ ...x, price: x.price * k });
  return {
    ...p,
    label,
    fetchCandles: async (iv, n) => (await p.fetchCandles(iv, n)).map(c),
    fetchPrice: async () => (await p.fetchPrice()) * k,
    fetchTrades: async (n) => (await p.fetchTrades(n)).map(l),
    fetchBook: async (n) => { const b = await p.fetchBook(n); return { bids: b.bids.map(l), asks: b.asks.map(l) }; },
  };
}

// Price feeds and order-flow feeds for every market.
export function createProviders(env = process.env) {
  const gold = createProvider(env);
  if (gold.demo) {
    const btc = scaled(createDemo(), 29, 'Demo data');
    const us30 = scaled(createDemo(), 21, 'Demo data');
    const silver = scaled(createDemo(), 0.011, 'Demo data');
    return { providers: { gold, btc, us30, silver }, flowProviders: { gold, btc, us30: null, silver: null } };
  }
  const btc = createBinance({ base: env.BINANCE_BASE || undefined, symbol: env.BTC_SYMBOL || 'BTCUSDT' });
  // US30: Dow futures from Yahoo. No free order flow or order book exists for it.
  const us30 = createYahoo({ symbol: env.US30_SYMBOL || 'YM=F' });
  // Silver: COMEX silver futures from Yahoo (2 years of 1H history); shown at spot XAG/USD prices.
  const silver = createYahoo({ symbol: env.SILVER_SYMBOL || 'SI=F', label: 'Silver futures (SI)' });
  return { providers: { gold, btc, us30, silver }, flowProviders: { gold: createFlowProvider(env, gold), btc, us30: null, silver: null } };
}
