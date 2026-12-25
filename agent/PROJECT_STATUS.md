# Project status

Updated 2026-12-25. Current state: **The dashboard has its new design. Phase 4, first part (chart pictures) built. Telegram can now be read with your own account; it needs a first sign-in by you.**

| Phase | State |
|---|---|
| 1. Foundation | Done |
| 2. Signal engine | Done, except that no real channel messages or AI key were available to test with |
| 3. Telegram | Built, with your own account or a bot. Tested against a stand-in. Not yet tested with real messages |
| 4. YouTube audio and chart analysis | Chart pictures built. Livestream audio and video not started |
| 5. WhatsApp forwarding | Dropped by the owner. Signals come from Telegram |
| 6. Risk engine | Not started (signal lifetime and blocked instruments are applied; the other limits are only stored) |
| 7. Paper trading | Not started |
| 8. Exness demo | Not started, depends on Exness (see below) |
| 9. Final dashboard | New design built for every page, with live charts. Account figures and real trades follow with Phases 7 and 8 |
| 10. Reliability and deployment | Started: Docker, Windows scripts, restart recovery |

## Dashboard redesign

| Requirement | State |
|---|---|
| One dark design on every page, for desktop, tablet and phone | Done. Checked at 1440, 1100, 820 and 390 pixels |
| Live candles: gold, silver and euro from OANDA, Bitcoin from Bitstamp, through TradingView's official chart | Done. Needs internet on the PC |
| Candle length, line or candles, moving average, full screen | Done |
| Approve or reject a trade from the Overview | Done for complete signals. Corrections and updates open the Approvals page |
| Positions, Trade history and Performance | Done, from the database. Empty until paper trading exists (Phase 7) |
| Exness demo status always visible | Done. Shows "Not connected" until Phase 8 |
| Balance, equity and profit | Empty until an account is connected. No example figures are shown |
| The running Exness trade drawn on the chart | Not possible in TradingView's free chart, because other programs cannot draw in it. Needs a chart fed with Exness prices (Phase 8) |

The chart is for viewing only. TradingView does not let the agent read its prices, so they are never used for a trade. The browser asks TradingView for the chart, so TradingView sees the PC's internet address and the chosen market, but nothing about signals or the account.

| Check | Result |
|---|---|
| API, engine and database tests | 259 passed |
| Browser test, with the new pages and all sizes, using a stand-in for the chart | 1 passed |
| The real OANDA gold chart inside the dashboard | Shown |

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
| A trade read from a picture always needs approval | Done, on purpose |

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
| Clear, complete signal | `Clear`. Nothing is traded until Phase 7 |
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
| Keep a plan as "waiting". Trigger one side only after a break, a candle close ("cc", confirmed by the owner) and a retest | 6 and 7. The order proposed to the owner: a candle closes beyond the level, price returns to it, then enter. To be confirmed before it is built |
| **Wider stop on BTCUSD: 350 points from the entry by default** (confirmed by the owner, range 300 to 400, 1 point taken as 1 dollar), instead of the chart's stop (58 on this chart). The original stop stays in the history | 6 |
| **Stop on gold (XAUUSD): 8 to 10 dollars from the entry** (stated by the owner). Default 9, the middle, adjustable in Risk management | 6 |
| Stop distance for other instruments | 6. Not decided yet. Without one, the signal needs approval |
| A wider stop means a smaller position, so the money at risk stays within the limits | 6 |

Until then, written plans of this kind always need approval and are never marked "Clear".

## Known limitations

- For a bot, Telegram keeps unread messages for about a day. Anything older is lost if the PC was off longer.
- Deleted messages are not noticed, so a deleted signal stays until it expires or is cancelled.
- A forwarded message no longer shows what it replied to, so an update may need your choice of signal.
- With a bot, groups are not read, because any member could post a signal. With your account, only administrators count.
- The rules read English. Other languages need the AI reader; without it they go to approval or are logged as not understood.
- Messages are handled one at a time, in order. A slow AI answer delays the next message by up to about a minute.
- Symbols are not yet checked against what Exness offers (Phase 8), and prices are not compared with the market (Phase 6).
- Updates to open positions are only recorded until Phase 7.
- Demo auto trading and "New trading" are refused until paper trading exists (Phase 7).
- No password reset or extra-user screen yet.
- No backup script yet (Phase 10).
- AI models are not chosen. Run `check-pc.bat` and share the result before Phase 4.

## Needed from the owner

| For | What |
|---|---|
| Checking Phase 2 | 10-20 real messages, including updates and cancellations. Optional: an Anthropic API key, entered in Settings |
| Finishing Phase 3 | Sign in under Signal sources with your own Telegram account and choose the signal chat. Steps are in docs/TELEGRAM.md |
| Phase 4 | Permission from the channel owner to process the stream, or recordings you are allowed to use |
| Phase 8 | Exness's written answer on whether your account can use the Trading API, whether demo accounts can, and whether AI-assisted automation is allowed |

Exness API access is unconfirmed. Secondary sources conflict, and one says it is limited to certain countries.
