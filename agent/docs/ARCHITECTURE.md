# Architecture

```
Telegram / YouTube                       (Phases 3-4)
        |  raw events, stored unchanged
        v
  rules, then optional AI                (Phase 2)   readers only propose data
        v
  deterministic validation + risk engine (Phases 2, 6)
        |-- unclear --> approval centre
        v
  paper engine at Exness prices          (Phase 7), copied to the Exness demo account when turned on (Phase 8)

Browser <--HTTP + WebSocket--> API --> PostgreSQL (source of truth)
                                |----> Redis (queue + live events) <--> worker
```

| Folder | Role |
|---|---|
| `packages/shared` | Types and validation used by the API and dashboard |
| `apps/api` | API (`server.ts`) and background worker (`worker.ts`), two separate processes |
| `apps/api/migrations` | Database schema. Applied files are never edited; add a new one |
| `apps/api/src/signals` | Signal engine: `rules.ts` and `ai.ts` read, `validate.ts` checks, `engine.ts` matches, stores and decides |
| `apps/api/src/telegram` | Telegram: `api.ts` calls the Bot API, `reader.ts` runs in the worker and stores messages. `account.ts` is the owner's own account, with reading functions only, and `account-reader.ts` asks for the one chosen chat |
| `apps/api/src/chart` | Chart pictures: `ocr.ts` reads text, `read.ts` reads a picture on the server, `signal.ts` turns it into events. The steps are in `packages/shared` (`chart-geometry.ts`, `chart-reader.ts`), so the browser uses the same ones |
| `apps/api/src/youtube` | Live streams: `live.ts` asks YouTube's official API who is live, `watch.ts` decides when speech or chart text is an entry. The Live stream page reads a tab the owner shares. See [YOUTUBE.md](YOUTUBE.md) |
| `apps/web` | Next.js dashboard, exported as static files and served by the API. Colours, buttons and panels are defined once in `app/globals.css` and `components/ui.tsx` |
| `scripts`, `e2e` | Windows scripts, browser test |

## Decisions

- **No live trading.** The mode, orders and positions have database constraints that allow only paper and demo.
- **The model never trades.** It outputs data; ordinary tested code decides and executes.
- **One order per intent.** `orders.execution_key` is unique. An order whose result is unknown becomes `UNCERTAIN` and is reconciled, never resent.
- **One path for every message.** Sources call `SignalEngine.ingest`; only the worker processes. Order is by arrival, and a row in `extractions` makes each message count exactly once.
- **Stored first, confirmed second.** Telegram is told a message arrived only after it is in the database. A crash can repeat a message, which is ignored, but not lose one.
- **Pictures are measured, not guessed.** A printed price counts only where the scale says it belongs. The AI can add a doubt but never change a measured price.
- **Doubt goes to a person.** The engine never picks between conflicting signals or guesses which signal an update means. An approval applies only to the version that was on screen.
- **Permanent history.** Triggers block changing or deleting source messages, signal events, deals and logs. An edited message is a new revision.
- **This PC only, by default.** The port is bound to 127.0.0.1. Requests with an unknown host or origin are refused. Online use is a separate mode (`hosted.ts`, `PUBLIC_URL`) that refuses to start without https and a setup code.
- **PostgreSQL decides, Redis helps.** Controls such as the emergency stop work while Redis is down.
- **Missing is not zero.** Account figures are empty until an account exists.

## Exness prices and paper trades

- **`bridge/exness_prices.py`** runs on the owner's PC, reads MetaTrader 5 and posts to `POST /api/exness/prices`. It has its own token, derived from `ENCRYPTION_KEY`, which opens nothing else. It checks for a demo account at every step.
- **`apps/api/src/paper`**: `sim.ts` is the whole simulation as pure functions. `engine.ts` applies each delivery in one transaction together with `quotes.cursor`, so every price counts exactly once, also after a crash. `replay.ts` runs the same simulation on past candles.

- **`apps/api/src/estimate.ts`** feeds the same paper engine without the PC: a public price plus the difference the owner measured. Its instruments have the broker `ESTIMATE`, which the gate and `guard_order` accept for paper only. Measured results: [ESTIMATES.md](ESTIMATES.md).

## Prices on the dashboard

With the PC connected, candles come from Exness. Until then there are two sources, for viewing. Trades never use them directly.

- **TradingView's official chart** runs in a sandboxed frame. `https://www.tradingview-widget.com` is the only outside address the content security policy allows. The dashboard cannot read prices from it.
- **`GET /api/market`** serves candles of 8 markets from Binance's public market data (`MARKET_DATA_URL`, no key). The server asks only while an Overview page is open, once for all of them, and at most every 1.5 seconds.

The wheel and the live candles are drawn on canvas in `apps/web/components/terminal`. The 12 checks are the reason codes of the signal engine; the dashboard decides nothing itself.
- **Risk engine** (`apps/api/src/risk/`): `gate.ts` holds every rule as one pure function. `engine.ts` gathers the figures, records the check and handles the daily loss lock. Call `observe()` with each new equity figure, and `check()` in the same transaction that inserts the order.
- **`apps/api/src/demo/engine.ts`** copies paper trades to the demo account. The paper trade is the plan, the demo trade follows it. Each has its own risk check, a number of its own in MetaTrader 5 (`magic`) and a unique execution key. An order is marked as sent before it is handed over, is handed over once, and is afterwards only looked up, never repeated. The program refuses it on a real account, when late, or when the price moved. `guard_demo_order` refuses demo orders in the database while they are switched off.
- **`apps/api/src/alerts.ts`, `backup.ts`**: web push to known push services only, and AES-256-GCM backups that load only into an empty agent.
- **`packages/shared/src/zones.ts`** finds the buy and sell areas for the chart and for every market. No trading code uses it. Measured results: [AREAS.md](AREAS.md).
- **The `guard_order` trigger** repeats the most important rules in the database: an order needs its own passed check, at most a minute old, for an Exness instrument (or an estimated one, for paper only), while new trading is on.
- **`packages/shared/src/risk.ts`** has the stop and size calculation. The API and the dashboard use the same code.
