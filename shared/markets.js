// The markets the terminal trades and, per timeframe, the strategies that
// earned a place on real data (docs/backtest-results.md). A strategy listed
// here still has to pass the live approval gate on every re-test before its
// setups are traded; otherwise they are shown as "watch only".

export const MARKETS = [
  {
    id: 'gold',
    label: 'Gold',
    pair: 'XAU/USD',
    symbol: 'PAXGUSDT',
    tv: 'OANDA:XAUUSD',
    unit: 'oz',
    lot: 100,
    costBps: 1, // round-trip spread + slippage, in basis points of price (about $0.40/oz)
    round: 50, // round-number step for the daily key levels
    closedWeekends: true, // spot gold is shut Friday 21:00 to Sunday 23:00 UTC (PAXG is not)
    // Only strategies profitable in each of the last 3 years (docs/backtest-results.md).
    // Dropped after the 3-year check: 15m volume breakout, zone retest, EMA pullback,
    // zone rejection; 5m trap + order flow, session sweep, zone rejection; 1m sweep into zone.
    plays: {
      // Scalp: NY VWAP reclaim with the 1H EMA 50 trend (1 year 5m: 183 trades,
      // 43% won, PF 1.26; picked on 2024-25 data and confirmed on 2025-26).
      M5: { htf: 'H1', history: 105000, strategies: [{ id: 'liq_sweep', rr: 2, gate: 0.625 }, { id: 'vwap_rc_ny', rr: 2, gate: 0, maxPerDay: 3 }] },
      // Swing: 3 years, profitable each year, sells as well as buys.
      H4: { htf: 'D1', history: 6600, strategies: [{ id: 'vwap_band', rr: 5, allHours: true, gate: 0 }, { id: 'vwap_pullback', rr: 3, allHours: true, gate: 0 }] },
    },
  },
  {
    id: 'btc',
    label: 'Bitcoin',
    pair: 'BTC/USD',
    symbol: 'BTCUSDT',
    tv: 'BINANCE:BTCUSDT',
    unit: 'BTC',
    lot: 1,
    costBps: 2,
    round: 1000,
    plays: {
      // Bitcoin trades around the clock: these strategies also scan outside London/NY hours.
      // Only strategies profitable in each of the last 3 years at the 0.02% cost used here.
      // Dropped after the 3-year check: 15m volume surge, zone rejection; 5m trap + order
      // flow, session sweep, zone rejection; 1m sweep into zone.
      // Scalp: VWAP reclaim in the London/NY mornings with the 1H EMA 50 trend
      // (2 years: 462 trades, 34% won at 3R, PF 1.26, profitable in each third).
      M15: { htf: 'H1', history: 70000, strategies: [{ id: 'trap_trend', rr: 2, allHours: true, gate: 0.625 }, { id: 'ema_pullback', rr: 3, allHours: true, gate: 0.75 }, { id: 'vwap_rc_ln', rr: 3, allHours: true, gate: 0, maxPerDay: 3 }] },
      // Crypto trend breakout: 48-hour high/low broken on volume with taker flow (3 years: 492 trades, PF 1.14 at futures taker fees).
      H1: { htf: 'H4', history: 26000, strategies: [{ id: 'donch_break', rr: 3, allHours: true, gate: 0 }, { id: 'zone_retest', rr: 5, allHours: true, gate: 0 }, { id: 'pdhl_reject', rr: 5, allHours: true, gate: 0 }] },
      // Swing: 3 years, profitable each year, longs and shorts both.
      H4: { htf: 'D1', history: 6600, strategies: [{ id: 'vwap_pullback', rr: 2, allHours: true, gate: 0 }, { id: 'donch_break', rr: 5, allHours: true, gate: 0.625 }] },
    },
  },
  {
    id: 'us30',
    label: 'US30',
    pair: 'Dow Jones',
    symbol: 'YM=F',
    tv: 'OANDA:US30USD',
    unit: 'contract',
    lot: 1,
    costBps: 1,
    round: 250,
    closedWeekends: true,
    // Dow futures, 1h, Jun 2024 - Nov 2026 (the history Yahoo provides): of 150
    // strategy combinations only liquidity absorption passed the strict test
    // (profitable in each third of the period, PF 1.68, longs and shorts both
    // positive): 38 trades, so about one signal every three weeks.
    plays: {
      H1: { htf: 'H4', history: 11000, strategies: [{ id: 'liq_absorb', rr: 2, allHours: true, gate: 0.625 }] },
    },
  },
];

MARKETS.push({
  id: 'silver',
  label: 'Silver',
  pair: 'XAG/USD',
  symbol: 'SI=F',
  tv: 'OANDA:XAGUSD',
  unit: 'oz',
  lot: 5000,
  costBps: 4, // about 0.02 per oz round trip on a 42 silver price
  round: 0.5,
  closedWeekends: true,
  // Silver futures, 1H and 4H, Jul 2024 - Nov 2026 (the 2 years Yahoo provides),
  // 0.04% cost per trade: kept only combinations profitable in each third of the
  // period with longs and shorts both profitable (docs/backtest-results.md).
  //   1H volume surge go, 2R, 5/8: 98 trades, 44% won, PF 1.44
  //   1H volume breakout, 2R: 64 trades, 44% won, PF 1.48
  //   4H trend breakout, 1.5R, 4/8: 76 trades, 49% won, PF 1.37
  // No 5m/15m strategy could be tested (only 60 days of 5m history exist), so
  // silver has swing setups only.
  plays: {
    H1: { htf: 'H4', history: 11000, strategies: [{ id: 'surge_go', rr: 2, allHours: true, gate: 0.625 }, { id: 'vol_breakout', rr: 2, allHours: true, gate: 0 }] },
    H4: { htf: 'D1', history: 2800, strategies: [{ id: 'donch_break', rr: 1.5, allHours: true, gate: 0.5 }] },
  },
});

export const MARKET_BY_ID = Object.fromEntries(MARKETS.map((m) => [m.id, m]));
export const PLAY_TFS = ['M1', 'M5', 'M15', 'H1', 'H4'];
// Scalp mode: the fast plays (London/NY intraday). Swing mode: 1H and 4H.
export const SCALP_TFS = ['M1', 'M5', 'M15'];
export const SWING_TFS = ['H1', 'H4'];
export const modeOf = (tf) => (SCALP_TFS.includes(tf) ? 'scalp' : 'swing');
