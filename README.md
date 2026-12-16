# Pulse Scalper: Gold and Bitcoin scalping terminal

![Pulse Scalper](docs/screenshot.png)

A self-hosted terminal for scalping Gold (XAU/USD) and Bitcoin (BTC/USD) on the
1m, 5m and 15m charts. It finds setups, verifies each one against volume,
liquidity and order flow, draws the trade on the chart, and paper-trades it
automatically so you can track performance.

## What it does

- **Scalp and Swing modes.** A switch in the header. **⚡ Scalp** shows only the 5m/15m strategies, which trade the London and New York mornings, with a "scalp day" box: at most 3 scalps a day, done for the day after 2 losses, and the scalp windows in your own time. **📈 Swing** shows only the 1H/4H strategies. Signals, the setup panel, the scoreboard and the track record all follow the mode.
- **Today's key levels.** At each day's open (00:00 UTC) the terminal draws up to three resistance (R1-R3) and three support (S1-S3) levels from 30 days of 1H/4H swings, the previous day and week highs and lows, and round numbers; they stay fixed all day. Tested at each open over a year of gold and two years of BTC: R1/S1 broke about as often as they held, so they are marked as **decision** levels (wait for a 1H close or a clear wick); R2/S2 and beyond reversed 54-61% of the time they were reached, against 47-50% for random levels at the same distance, so they are marked as **reaction zones**.
- **Two markets, three timeframes.** Switch between Gold and Bitcoin, and between 1m, 5m and 15m. The other market's price and any live signal stay visible in its tab.
- **Automatic trade boxes.** When a setup forms, a position box grows out from the entry candle: for a sell, red above (stop) and green below (target); for a buy, the reverse. Past trades stay on the chart with their result.
- **Verified setups.** Each setup lists its confluence checks: higher-timeframe trend, structure, liquidity sweep, candle delta, cumulative delta, session and room to target (plus hedge-fund positioning for gold).
- **Trap detection.** Breakouts and breakdowns that fail within 5 candles are flagged and labelled on the chart.
- **Volume surges.** Candles with 2.5x+ average volume where buyers or sellers dominated are highlighted and tagged.
- **Everything live.** Your browser streams candles, every trade and the top of the order book (10 times a second) straight from Binance, so prices, whales, order flow and the book update instantly without waiting on the server. If the stream is blocked, the page falls back to the server every few seconds.
- **News.** Headlines from free feeds, checked every few seconds and tagged by market, impact and likely direction, plus a countdown to high-impact US events.
- **Paper auto-trader.** Takes every setup from a proven strategy on both markets, sizes it to your risk %, and manages stop, target and time stop. Shows equity, win rate, profit factor, open trades and history.
- **Track record.** The last 30 days of trades from the proven strategies on both markets, replayed as a $10,000 account at 1% risk, so you can see how the terminal is doing even right after the paper account resets.
- **Always-on zones.** Up to two fresh buy zones (demand) below price and sell zones (supply) above stay on the chart; zones scoring 70+ and untouched order blocks are drawn with a glowing border as STRONG BUY/SELL ZONE; the setup guide card can be dragged anywhere.
- **Zones ahead of price.** The next buy zone below and sell zone above (from the chart's timeframe and the 1H chart) are drawn before price gets there, each with a planned limit entry, stop and 2R target. A zone pulses when price is within one ATR of it.
- **Memecoin radar.** Live pump/dump detection on Binance memecoins, found automatically: futures contracts in Binance's Meme category, spot memecoins, and every futures contract listed in the last 3 weeks. 1-minute volume, taker buy/sell flow, order book, and for futures the funding rate and open-interest change. Tested on 14 days of data: pumps usually faded within the hour, so it shows when a coin is moving, not a buy signal; FADE setups are marked experimental.
- **Crypto market.** A third tab next to Gold and Bitcoin. ETH, SOL, XRP, DOGE and ADA each run only the strategies that were profitable on that coin in every one of the last 3 years with longs and shorts both profitable (shared/altplays.js; 2,246 combinations tested, forex EUR/USD tested too but nothing held up). Memecoins: chart any Binance memecoin (5m, 15m, 1h) with zones ahead of price, and LONG/SHORT signals from the only strategy that held up on memecoins in a 1-year backtest of 23 coins (trap + order flow on 15m, 6/8+ confluence: 76 trades, PF 1.31, +14.3R). A scanner checks every memecoin after each 15-minute close.
- **TradingView view.** A switch swaps in TradingView's own chart for the current market and timeframe.

## Strategies

Only strategies that made money on real history, in both the first 60% and the
last 40% of the period, are traded ([full results](docs/backtest-results.md)):

Only strategies that made money in **each** of the last 3 years (Nov 2023 -
Nov 2026), with costs, are traded. Strategies that looked good on 1-2 years but
lost over 3 were removed ([full results](docs/backtest-results.md)):

| Market | TF | Strategy | Target | Min. confluence | Trades (3 years) | PF | Total |
|---|---|---|---|---|---|---|---|
| Gold | 5m | Liquidity sweep (London/NY, with 1H trend) | 2R | 5/8 | 107 | 1.31 | +18.7R |
| Gold | 5m | NY VWAP reclaim (with the 1H EMA 50 trend) · scalp | 2R | none | 183 (1 year, 43% won) | 1.26 | +27.2R |
| Gold | 4h | VWAP 2-sigma snap-back | 5R | none | 97 (32% win) | 2.01 | +66.7R |
| Gold | 4h | VWAP trend pullback | 3R | none | 49 (45% win) | 2.41 | +38.4R |
| Bitcoin | 15m | Trap with trend | 2R | 5/8 | 74 | 1.69 | +26.3R |
| Bitcoin | 15m | EMA trend pullback | 3R | 6/8 | 203 | 1.24 | +34.6R |
| Bitcoin | 15m | VWAP reclaim, London/NY mornings · scalp | 3R | none | 462 (2 years, 34% won) | 1.26 | +79.0R |
| Bitcoin | 1h | Trend breakout | 3R | none | 492 | 1.24 | +82.3R |
| Bitcoin | 1h | Zone retest | 5R | none | 50 | 2.23 | +38.9R |
| Bitcoin | 1h | Previous-day high/low rejection | 5R | none | 148 | 1.38 | +41.9R |
| Bitcoin | 4h | VWAP trend pullback | 2R | none | 93 | 1.69 | +34.9R |
| Bitcoin | 4h | Trend breakout | 5R | 5/8 | 54 | 1.69 | +26.4R |
| Silver | 1h | Volume breakout | 2R | none | 67 (2.4 years, 43% won) | 1.45 | — |
| Silver | 1h | Volume surge go | 2R | 5/8 | 101 (44% won) | 1.42 | — |
| Silver | 4h | Trend breakout | 1.5R | 4/8 | 78 (51% won) | 1.53 | — |
| US30 | 1h | Liquidity sweep + absorption (reversal after stops are taken) | 2R | 5/8 | 47 (2 years) | 1.64 | — |

Gold 4h targets were checked at 1R to 5R on 3 years of PAXG and, separately, 2
years of COMEX gold futures. Only these targets made money in every third of both
datasets: snap-back at 5R (PF 2.01 and 1.75) and pullback at 3R (PF 2.41 and
2.26). Lower targets win more often but lost money in some periods.

Bitcoin figures use the terminal's 0.02% cost per trade (CFD-like). At Binance
futures taker fees (0.08%) the 15m strategies and the 1h trend breakout drop
below the bar; the 1h zone retest and day high/low rejection and both 4h
strategies still pass.

The two VWAP-reclaim scalps were chosen on the first year of data and then
checked on the second year, which they had not seen (gold: PF 1.30 then 1.33;
BTC: 1.23 then 1.43). Pausing a strategy after a losing month was also tested
and made results worse (the skipped trades were profitable), so strategies are
not switched off for a bad recent stretch.

The server re-tests every play every 12 hours. A play is traded only while,
with the quality filter, it has 20+ trades, profit factor ≥ 1.15, an average of
+0.05R or more, and a profit on the most recent 40% of its history. Watch-only
setups are drawn faintly on the chart with their confluence score; the
auto-trader ignores them.

Gold 1m only works with tight spreads: at double trading costs it loses money.
Bitcoin has no proven 1m or 5m strategy yet.

## Auto-trader

- **Defaults:** $10,000 paper balance, 1% risk per trade, up to 3 open trades per market, 5% daily loss limit. It starts on its own.
- **Costs:** fills include 1 basis point for gold and 2 for Bitcoin.
- **Safety:** skips a setup if price has moved so far that reward/risk falls below 1.5, stops opening trades after the daily loss limit, and closes trades after 64 candles.
- **News:** it trades through news by default. Set `NEWS_PAUSE=1` to hold new trades within 5 minutes of high-impact events.
- **Access:** set `ADMIN_TOKEN` so only you can change settings when the site is public.
- **Real money:** orders go through a broker object (`paperBroker` in `shared/autotrader.js`). A live broker implements the same `fill()` call.

## Signal copier (Exness MT5)

The `copier/` folder copies gold signals (from a WhatsApp channel or pasted text)
onto an Exness MetaTrader 5 account, with risk sizing and safety limits. See
[copier/README.md](copier/README.md).

## TradingView indicator

`tradingview/pulse-gold-sweep.pine` is a liquidity-sweep indicator for XAUUSD with
a built-in results table and alerts the copier can trade. 3-year backtest and
setup: [tradingview/README.md](tradingview/README.md).

## Run it

Requires Node.js 20.12 or newer.

```bash
npm install
cp .env.example .env
npm start                 # http://localhost:3000
```

- `npm run demo`: offline, on synthetic data.
- `npm test`: the test suite.
- `npm run backtest`: backtest every play on real data.

On start the server backtests one play at a time in a worker: the 15m plays
are ready in about a minute and the 1m plays after about five. Setups appear
once a timeframe's backtest finishes.

**Hosting:** the Render blueprint (`render.yaml`) deploys it as a web service.
Render's free plan stops a service after 15 minutes without visitors. On
Render the server requests its own address every 10 minutes to stay awake
(`KEEP_ALIVE=0` turns that off); a paid instance is the dependable way to run
it around the clock. The server uses about 130 MB of memory, peaking near 200 MB while it
backtests.

## Data

| What | Source |
|---|---|
| Gold chart candles | Binance's XAUUSDT gold perpetual (deep, real volume), shifted onto the live spot price. Where Binance futures are blocked, candles are built from the live spot ticks while the server runs, with shifted PAXG candles for older history. |
| Gold price | Live spot XAU/USD from Swissquote's public quote feed, polled every second (set `SPOT_GOLD=0` to turn it off). The candles, order flow and signals come from PAXG/USDT, which the strategies were tested on, shifted by the live spot–PAXG gap so everything lines up with spot. |
| Gold candles | PAXG/USDT on Binance by default. Set `PROVIDER=oanda` with a free OANDA practice key for spot XAU/USD, the same prices as TradingView's `OANDA:XAUUSD`. OANDA candles carry no buy/sell volume, so the order-flow checks are skipped and the gold 5m strategy (which requires them) stays idle on that feed. |
| Bitcoin prices | BTC/USDT on Binance. |
| Silver | COMEX silver futures (SI=F) from Yahoo Finance for candles (2 years of 1H), shown at live spot XAG/USD prices from Swissquote (the gap is tracked and applied, as for gold). No free order flow. Swing setups only: no 5m/15m strategy could be tested on 60 days of 5m history. |
| US30 | Dow Jones futures (YM=F) from Yahoo Finance: 1h candles for 2 years, real volume, no key. No order book or order flow (that is paid CME data). Set `US30_SYMBOL` to change the symbol. |
| Order flow, whales, order book | Binance trade stream and order book. For gold this is the PAXG market, shifted to line up with the price feed. |
| Big players (gold) | CFTC Commitments of Traders, used as one confluence check. |
| News | Cointelegraph, CoinDesk and MarketWatch feeds, and the Forex Factory weekly calendar. Headlines arrive a few seconds after publication. |

## Project layout

```
server/index.js          web server and engine: prices, history, backtests, live scans
server/bt-worker.js      runs full backtests off the main thread
server/news.js           headline feeds and economic calendar
server/paper.js          auto-trader with file storage
server/providers/        binance, oanda, twelvedata, demo
shared/markets.js        markets and the strategies traded on each timeframe
shared/strategies.js     setup detection (zones, traps, breakouts) and buy/sell areas
shared/confluence.js     confluence checks
shared/bot.js            backtester, approval gate, live analysis
shared/autotrader.js     auto-trader engine and paper broker
shared/flow.js           delta, whales, order-book walls
public/                  the terminal UI
test/                    node:test suite
```

The chart is [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts)
(Apache 2.0).

## Disclaimer

Analysis tool, not financial advice. The auto-trader uses simulated money.
Results are measured on past data and do not guarantee future results.
Leveraged trading can lose more than you invest.
