# Project status

Updated 2026-12-27. Current state: **Paper trading and orders on the Exness demo account are built and tested against a stand-in for MetaTrader 5, not yet with a real one. The PC program and Telegram need you once. Demo orders are off until you turn them on. There is no way to trade real money.**

| Phase | State |
|---|---|
| 1. Foundation | Done |
| 2. Signal engine | Done, except that no real channel messages or AI key were available to test with |
| 3. Telegram | Built, with your own account or a bot. Tested against a stand-in. Not yet tested with real messages |
| 4. YouTube audio and chart analysis | Built: chart pictures, and live streams the owner shares from Chrome. Tested with a stand-in for YouTube and for speech, not yet with a real stream |
| 5. WhatsApp forwarding | Dropped by the owner. Signals come from Telegram |
| 6. Risk engine | Done. Runs before every paper trade |
| 7. Paper trading | Built. Tested with a stand-in for MetaTrader 5, not yet with real Exness prices |
| 8. Exness demo | Built. Tested with a stand-in, not yet with a real demo account |
| 9. Final dashboard | Every page works with paper and demo trades |
| 10. Reliability and deployment | Docker, Windows scripts, restart recovery, online hosting, encrypted backups, phone alerts |

## Paper trading without a PC

Asked for by the owner, who has no computer: follow a public price, corrected by the measured difference to Exness. Details and measurements: [docs/ESTIMATES.md](docs/ESTIMATES.md).

| Requirement | State |
|---|---|
| The owner types the Exness price; the agent works out the difference, and refuses wrong numbers, closed markets and moments when the price runs | Done |
| Gold follows real gold, Bitcoin follows Binance. The difference to Exness's published prices was measured over 15 days | Done |
| Paper trades only. The risk gate and the database refuse estimates for the demo account | Done |
| Real Exness prices take over new trades as soon as a PC sends them | Done |
| Trades, chart and areas are labelled as estimated; gaps while a trade was open are logged | Done |

| Check | Result |
|---|---|
| API, engine, rules, database and stream tests | 524 passed |
| Browser tests, one of them for this page on a phone screen | 4 passed |

**Not tested:** a comparison with the owner's Exness app, and a trade while the gold market is open.

## Chart and areas

| Requirement | State |
|---|---|
| Chart moves like other trading charts: swipe or drag in any direction, pinch or wheel zoom, stretch the price scale, cross hair, full screen, back to now | Done |
| Older candles load while moving back. 4 hour and 1 day candles | Done |
| Prices refresh every second instead of every two | Done |
| Buy and sell areas, trends, stop and room to the next area for gold and every other market | Done |

The areas were measured on 180 days of public prices and gave no advantage over random prices: [docs/AREAS.md](docs/AREAS.md). They are for planning and the agent never trades them.

**Not tested:** a real iPhone or Android phone (touch was tested in Chrome's phone mode), and areas from real Exness prices.

## Phase 4, second part: live streams

How it works: [docs/YOUTUBE.md](docs/YOUTUBE.md).

| Requirement | State |
|---|---|
| Watches up to three channels and reports when one goes live, with YouTube's official API | Done |
| Reads the chart of a stream the owner shares, in the browser | Done |
| Understands trading speech in Urdu, Hindi and English | Done for text. The sound becomes text in Chrome |
| A box alone is never a trade; the speaker's entry or "trade active" on the chart is | Done |
| While Bullish Bull Master is live, the stream decides and not Telegram | Done |
| A Telegram plan waits for a candle close beyond its level. The retest can be added under Risk management | Done |
| Asks before every stream trade, unless the owner switches that off for a channel | Done |

| Check | Result |
|---|---|
| API, engine, rules, database and stream tests | 481 passed |
| Browser tests: paper and demo trade with chart gestures; reset of the sign-in; a stream shared from a real tab becomes a signal | 3 passed |

**Not tested:** a real YouTube key, a real stream, and Chrome's speech recognition with real speech. The browser test shares a real tab with a drawn chart, and the words come from a stand-in.

**Not built on purpose:** downloading streams on the server. YouTube's terms do not allow it.

## Phase 8: orders on the Exness demo account

The owner gave Exness's written answer on 2026-12-27: support said there are no restrictions on trading robots on MT4 and MT5. It does not mention AI or demo accounts, and is not an approval of real-money trading.

| Requirement | State |
|---|---|
| Off by default; only the owner can turn it on; switches off when another account signs in | Done |
| Real accounts refused by the program before every order, and by the database | Done |
| Own risk check with the demo account's money; own daily loss figures | Done |
| Stop and target placed with the order; partial close, breakeven and closing follow the paper trade; a stop is never moved further away | Done |
| Each order handed over once. Without a clear answer it is looked up, never repeated | Done |
| Results from the deals MetaTrader 5 reports; shown apart from paper trades | Done |

| Check | Result |
|---|---|
| API, engine, rules, database, backup and alert tests; 8 tests of the PC program run inside them | 407 passed |
| Browser test: a Telegram signal becomes a paper trade and a demo trade, both closed by hand | 1 passed |
| Upgrade of a database from before Phase 8 | Settings kept, demo orders off |
| Windows script in PowerShell 7 with a stand-in for Python | Worked |

**Not tested:** a real MetaTrader 5 and Exness account, Windows, and an alert arriving on a real phone.

## Phase 7: paper trading

Steps are in [docs/EXNESS.md](docs/EXNESS.md).

| Requirement | State |
|---|---|
| Prices, contract sizes and account values from the owner's MetaTrader 5. The program refuses real accounts | Done |
| Market, limit and stop orders; stop, targets, partial close; spread, commission, slippage, overnight cost, margin, closed markets | Done |
| "Candle close, then retest" plans | Done |
| Breakeven at your distances; daily loss lock cancels waiting orders | Done |
| Channel updates change the matching trade only; several matches are a question for you | Done |
| One trade per signal, each price used once, also after a restart in the middle | Done |
| Close a trade or cancel an order by hand; live profit and loss | Done |
| Results by market, largest fall, average result against risk; always labelled as simulated | Done |
| Replay of a signal on past prices | Done |

| Check | Result |
|---|---|
| API, engine and database tests | 392 passed |
| Browser test: the real PC program with a stand-in for MetaTrader 5, a Telegram signal, a paper trade with partial close, closing by hand | 1 passed |
| Windows script in PowerShell 7 with a stand-in for Python | Worked |

**Not tested:** real MetaTrader 5, a real Exness account, and Windows.

## Online version

Steps and limits are in [docs/ONLINE.md](docs/ONLINE.md). The container was tested with 512 MB of memory and used about 72 MB when idle. Only the holder of the one-time setup link can create the owner account.

## Phone access

Asked for by the owner, and free: `phone-on.bat` shares the dashboard with the owner's own devices through Tailscale. Steps are in [docs/PHONE.md](docs/PHONE.md).

| Requirement | State |
|---|---|
| Off until the owner turns it on; `phone-off.bat` turns it off | Done |
| Encrypted, private to the owner's Tailscale account, and the agent's own sign-in on top | Done |
| Requests from the public internet are refused, even if public sharing is switched on in Tailscale | Done |
| Icon on the phone's home screen | Done |
| Alerts on the phone | Done, see [docs/CARE.md](docs/CARE.md) |

**Tested:** the script in PowerShell 7 with stand-ins for Tailscale and Docker (15 situations), and the dashboard on an emulated iPhone over HTTPS with the headers that Tailscale's source code shows it sends. **Not tested:** real Tailscale, a real phone, and Windows.

## Phase 6: risk engine

Applies now to every signal: your stop distances, the question about near targets, blocked instruments and signal lifetimes. Changing the limits judges waiting signals again.
Runs before every order: everything below.

| Requirement | State |
|---|---|
| Own stop: gold 9, Bitcoin 350 from the entry, more markets can be added. The signal's stop stays in the history | Done |
| Breakeven: the stop moves to the entry at 100 pips profit on gold (10 dollars, 1 pip taken as 0.10) and 500 points on Bitcoin. Adjustable for each market. Never moves a stop back | Done |
| Question for you when the nearest target is closer than the stop, or the market has no stop distance | Done |
| Position size from equity, stop, contract size, tick value, commission and slippage. Always rounded down; no trade when the smallest one is too large | Done |
| After 2 losing trades in a day nothing new opens and waiting orders are cancelled, until the next trading day (asked for on 2026-12-28). Adjustable | Done |
| Fixed size instead of a percentage: gold and Bitcoin 0.02 lots, for a balance of 1,000 dollars, with 3% combined risk and 4% daily loss (asked for on 2026-12-28). Traded as it is or not at all; the combined, daily and leverage limits still apply | Done |
| Limits: 0.25% per trade for markets without a fixed size, 0.5% for all open trades, 1% a day, 2 open trades, leverage 10, spread, late entry. All adjustable | Done |
| Refused: no stop, expired, repeated or blocked signal, old price, closed market, price already past the stop or a target, unknown account values | Done |
| Size never grows after a loss. Open risk and today's losses only make it smaller | Done |
| Daily loss lock: new trading goes off, shown on every page, unlocked by you and only after the day has ended | Done |
| Only prices and instruments from Exness | Done. Estimated prices only for paper trades, see above |
| The database itself refuses an order without its own passed check, with a larger size, or while trading is off | Done |
| Every check is stored with all its figures and cannot be changed | Done |
| Cancel waiting orders at the daily lock, manage open trades, compare the live account | Done |

**Smallest balance for 0.01 lots at 0.25% risk:** about 3,600 dollars for gold with a stop of 9, and about 1,400 for Bitcoin with a stop of 350. This uses the usual contracts (100 ounces, 1 bitcoin). The Bitcoin contract is not confirmed for Exness. Real trades use the account's own values.

| Check | Result |
|---|---|
| All API, engine and database tests, 59 of them for the risk engine | 327 passed (with phone access) |
| Browser test, including stop distances, size calculator and daily lock | 1 passed |
| Upgrade of a database from before Phase 6 | Settings kept, new limits added |

## Dashboard

Style chosen by the owner from a video of a futuristic animated terminal. Everything that moves shows real data.

| Part | Shows |
|---|---|
| Agent wheel | Live candles of 8 markets, the 12 checks the agent runs on a signal, and its verdict. Steps through the last 7 signals; can be paused |
| Market ranking and Price race | The same markets, strongest first, and where each price stands between its low and high |
| Gold chart | OANDA through TradingView's official chart. Also Bitcoin, silver and euro, candle lengths, line, moving average, full screen |
| Live candles | Moving candles from public Binance prices, with the agent's signals and recorded paper trades drawn in |
| Trade approval | Approve or reject complete signals. Corrections and updates open the Approvals page |
| Verdict, Decision journal, Performance, Positions, Trade history | From the database. Trades are paper trades |
| Balance, equity, profit | The paper account. Empty until Exness prices are connected. No example figures are shown |

- Works at 1440, 1100, 820 and 390 pixels. Movement stops when Windows is set to show fewer animations.
- The gold in the wheel is PAXG, a token backed by gold, because Binance has no gold spot price. It differs a little from OANDA and Exness.
- **The owner wants Exness prices everywhere.** These charts show OANDA and Binance until the PC is connected, and then change over to Exness.
- Chart prices are for viewing only. The risk engine refuses any price that is not from Exness.
- The PC contacts TradingView and Binance for prices. Neither receives signals or account data.
- An open trade is a long or short box with entry, targets, stop and live result. The trade on the demo account is shown instead of its paper twin.
- Buy and sell areas mark where the price turned before. They are only drawn; the agent does not trade them.

| Check | Result |
|---|---|
| API, engine and database tests | 264 passed |
| Browser test with every page and size, using stand-ins for prices | 1 passed |
| Real Binance prices and the real OANDA gold chart in the dashboard | Shown and moving |

## Phase 4, first part: chart pictures

A picture from Telegram, or one chosen in **Live signals > Chart picture**, is read on this PC. No AI key is needed and nothing is sent out.

| Requirement | State |
|---|---|
| Long and short boxes, light and dark charts, screenshots from a phone | Done |
| Each price found twice: measured on the price scale, and read from its printed label | Done. A price without a label is marked as approximate |
| Instrument, timeframe, current price and the written conditions | Done |
| Text and chart compared; every difference is a question for you | Done |
| Optional AI check when the drawing leaves something open. It cannot replace a measured price | Done, tested with a stand-in only |
| Picture stored in the database and shown next to the prices | Done |
| A trade read from a picture needs approval. Clear pictures the owner sends to their own bot do not, since 2026-12-29: they wait for the area, a candle close and the retest | Done, can be switched off |

**Tested with** the owner's real BTCUSD chart (all six prices exact; in half-size copies some labels were unreadable and those prices were up to 6 points off and marked as approximate; the picture is not in the repository) and four artificial charts. More real charts are needed before trusting other drawing styles.

**Not read:** arrows, plain lines without a box, handwriting, charts whose price scale is cut off, and pictures inside videos. These are logged for you to check.

## Phase 3: Telegram

Set up in **Signal sources**; steps are in [docs/TELEGRAM.md](docs/TELEGRAM.md).

| Requirement | State |
|---|---|
| Official Bot API, token stored encrypted | Done |
| New and edited channel messages, captions, replies, original ids and times | Done |
| Private forwarding inbox when the bot cannot join the channel | Done |
| Nothing is read until the owner allows the channel or chat | Done |
| Test, pause, change and remove the connection; outages and lost access are logged | Done |
| Edits do not repeat an instruction, undo a later stop change or revive an ended trade | Done |
| Pictures | Read since Phase 4 |
| Voice messages | Recorded and shown as not read. Comes with the audio part of Phase 4 |

The real Telegram service was reached and refused a wrong token as expected. **Not tested:** receiving real messages, which needs your bot. The tests use a stand-in (`e2e/fake-telegram.mjs`) that follows the published API description.

### Reading with your own account

Chosen by the owner, because the channel owner cannot be asked to add a bot.

| Requirement | State |
|---|---|
| Sign in with phone, code and two-step password. None of them is stored; only the resulting sign-in is, encrypted | Done |
| Only one chosen chat is asked for, from the moment it is chosen. Other chats never arrive | Done |
| No function to send, change or delete anything | Done, by design |
| New and edited messages, replies, captions, chart pictures | Done |
| Catching up after an outage (up to 500 messages), waiting when Telegram asks, pause, sign out at Telegram | Done |
| Groups: only administrators count | Done |

**Tested with the real Telegram service:** the encrypted connection, a refused API ID, and closing and reopening a stored connection. **Not tested:** a complete sign-in and real messages, which need your account.

## Phase 2: signal engine

A message is stored unchanged, read, checked and shown in the Live signals. Messages come from Telegram or from **Live signals > Test a message**.

| Situation | What happens |
|---|---|
| Clear, complete signal | `Clear`. Paper traded when New trading is on |
| Missing stop, blocked instrument, same trade within 6 hours | Rejected. A stop sent within 10 minutes reopens the signal for approval |
| Missing target, unclear instrument or entry, impossible prices, "maybe", language the rules cannot read | Approval. Missing or impossible values must be corrected first |
| Another signal for the instrument within 30 minutes with other prices or the opposite direction | Approval. For opposite directions, both signals are held |
| Copy of a trade that already ended | Rejected if you rejected it. Approval if the presenter cancelled or closed it |
| Update that fits one signal | Applied, with before and after kept |
| Update that fits several, comes from another source, or widens the stop | Approval. You choose the signal |
| Edited message | New revision. A changed price is applied and checked again; a removed instruction needs approval |
| Too old (default 15 minutes, 24 hours for limit and stop orders) | Expired |

The optional AI reader (Settings) handles only what the rules cannot read. It cannot use a price that is not in the message, or clear a doubt the rules raised.

| Check | Result |
|---|---|
| API, engine, rules and database tests on real PostgreSQL and Redis | 193 passed (257 with Phases 3 and 4) |
| Browser test, including test message, approval with correction and choosing a signal | 1 passed |
| Upgrade of a Phase 1 database | Settings kept |

**Not tested:** messages from Bullish Bull Master (the test messages were written by hand from common formats), and the AI reader with a real key (tested against a stand-in server only, which says nothing about how well it reads).

## Phase 1 test results

| Check | Result |
|---|---|
| API, database and unit tests on real PostgreSQL and Redis | 45 passed |
| Browser test (setup, limits, controls, live updates, phone width) | 1 passed |
| `start.ps1`, `stop.ps1`, `check-pc.ps1` in PowerShell 7 on Linux | Worked |
| Database and Redis stopped, then started | Reconnected, outage logged |
| Docker engine restarted (reboot) | Services returned; settings, sign-in and emergency stop kept |
| `.env` deleted with an existing database | Refused to start, data untouched |

**Not tested:** Windows itself, including the `.bat` files, Windows PowerShell 5.1 and the hardware detection in `check-pc.ps1`.

## Requirements from the owner's example (BTCUSD chart, 15 minutes)

The channel posts plans as chart pictures, for example: "Long above 48,050 / 48,100 with retest", "Short entry below 47,500 with retest", "No retest no trade", "Need retest & cc".

| Requirement | Phase |
|---|---|
| Read the picture: instrument, timeframe, both sides, entry, stop and target from the drawn boxes and price labels | Done |
| Keep a plan as "waiting". Trigger one side only after a break, a candle close ("cc", confirmed by the owner) and a retest | Done: a candle closes beyond the level, price returns to it, then enter |
| **Wider stop on BTCUSD: 350 points from the entry by default** (confirmed by the owner, range 300 to 400, 1 point taken as 1 dollar), instead of the chart's stop (58 on this chart). The original stop stays in the history | Done |
| **Stop on gold (XAUUSD): 8 to 10 dollars from the entry** (stated by the owner). Default 9, the middle, adjustable in Risk management | Done |
| Stop distance for other instruments | Done: add a market in Risk management. Without one, the signal needs approval |
| A wider stop means a smaller position, so the money at risk stays within the limits | Done |

Plans of this kind always need approval first and are never marked "Clear".

## Known limitations

- For a bot, Telegram keeps unread messages for about a day. Anything older is lost if the PC was off longer.
- Deleted messages are not noticed, so a deleted signal stays until it expires or is cancelled.
- A forwarded message no longer shows what it replied to, so an update may need your choice of signal.
- With a bot, groups are not read, because any member could post a signal. With your account, only administrators count.
- The rules read English. Other languages need the AI reader; without it they go to approval or are logged as not understood.
- Messages are handled one at a time, in order. A slow AI answer delays the next message by up to about a minute.
- Signals are compared with the market price and with what Exness offers just before a trade, not when they arrive.
- Paper trading stands still while MetaTrader 5 or the PC program is closed. Prices missed in between are checked afterwards, as far as MetaTrader still has them.
- No password reset or extra-user screen yet.
- AI models are not chosen. Run `check-pc.bat` and share the result before Phase 4.

## Needed from the owner

| For | What |
|---|---|
| Checking Phase 2 | 10-20 real messages, including updates and cancellations. Optional: an Anthropic API key, entered in Settings |
| Finishing Phase 3 | Sign in under Signal sources with your own Telegram account and choose the signal chat. Steps are in docs/TELEGRAM.md |
| Phase 4 | Permission from the channel owner to process the stream, or recordings you are allowed to use |
| Paper trading | MetaTrader 5 on your PC, signed in by you to a demo account, and `exness-on.bat` from Settings. The agent never needs the password |
| Phase 8 | Algo Trading switched on in MetaTrader 5, the program downloaded again, and "Turn on demo orders" in Settings |

Exness API access is unconfirmed. Secondary sources conflict, and one says it is limited to certain countries.
