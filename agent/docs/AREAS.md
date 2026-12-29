# Buy and sell areas

The terminal shows areas for every market: where the price turned before on 15 minute, 1 hour and 4 hour candles.
They are drawn for you to look at. **The agent never trades an area by itself**, and no trading code uses them.

| Shown | Meaning |
|---|---|
| `1h + 15m` | The candle lengths that show the area |
| `turned 4×` | How often the price turned there |
| `broken before` | The price closed through it, and it now works from the other side |
| `yesterday's edge` | Yesterday's high or low (UTC) lies in it |
| `stop` | A price just behind the area: its far edge plus a quarter of a usual hour's move |
| `next area 1:3` | The room to the next area is three times the distance to the stop |
| Trend | The 20 and 50 candle averages of each length |

## How well do they work?

Measured with the same code, on public Binance prices of 180 days (May to December 2026) for BTC, gold (PAXG), ETH and
EUR. Every two hours the areas were worked out from past candles only. The test took each touch within a day, with the stop
beyond the area. Costs such as the spread are not included. Overlapping tries make the numbers less certain than their count suggests.

| | Tries | Reached 1× the stop first | Reached 2× the stop first |
|---|---|---|---|
| At an area | 18,511 | 45.1% | 31.5% |
| At a random price nearby | 35,623 | 46.9% | 32.0% |
| Area, after a 15 minute candle closed back out | 14,151 | 47.3% | 32.2% |
| Random price, after the same close | 9,262 | 48.8% | 32.9% |

So an area alone gave **no advantage**. More touches, more candle lengths, the trend, broken areas and yesterday's edges
did not hold up in both halves of the time either. That is why the terminal shows facts and no score.

Areas are useful for planning: where a stop has room, how far the next obstacle is, and whether a trade is worth its risk.
