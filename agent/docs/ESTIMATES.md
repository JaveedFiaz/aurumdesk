# Paper trading without a PC

Exness sends prices only to its own programs, so real Exness prices need a PC with MetaTrader 5. Without one, the agent can follow a public price and add the difference to your Exness price. It is for **simulated money only**. Demo orders always need the real Exness price.

## Use it

1. Open **Settings > Paper trading without a PC** on the phone.
2. Look at the **Sell** and **Buy** price of gold (XAUUSD) in the Exness app, type both, and press **Save** right away. Do the same for Bitcoin.
3. Enter the simulated money and press **Turn on**.
4. Set **Trading mode** to **Demo auto trading** and switch on **New trading**.

Compare gold again after three days and Bitcoin after one day. Until then, new trades wait; open trades are still looked after. When your PC connects, new trades use the real Exness prices.

## How exact it is

Measured with Exness's own published prices, one per minute, 10 to 24 December 2026:

| Market | Followed price | Usual difference | Change of the difference after one day |
|---|---|---|---|
| Gold | price of real gold between banks | 0.24 | 95 of 100 within 0.32, worst 0.72 |
| Bitcoin | Binance | -40 | 95 of 100 within 27, worst 149 |
| Gold, not used | gold token on Binance | 17 | 95 of 100 within 8.21, worst 16.58 |

With a stop of 9 on gold and 350 on Bitcoin, the first two are good enough for paper trades. The gold token is not. The gold measurement used Dukascopy's price history. The live price comes from Swissquote, whose history is not public, so its difference shows only in your own comparisons. Settings shows how much it changed since the last one.

## Limits

- A trade that ended within these differences of its stop or target could have ended the other way at Exness.
- The spread is the one you typed. At Exness it grows during news.
- The free online version sleeps after about 15 minutes without visitors. Keep the page open while a trade runs. After a gap, the log says which trade cannot be relied on. `KEEP_AWAKE=1` keeps the agent awake, but uses up most of the free hours your account has for **all** its services.
- "Candle close, then retest" needs prices for the whole candle, so the agent must be awake during it.
