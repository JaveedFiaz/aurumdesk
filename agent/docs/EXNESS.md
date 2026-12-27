# Exness prices, paper trading and demo orders

The agent uses prices from your own MetaTrader 5, signed in to an Exness **demo** account. A small program on the PC sends them to the agent and, if you allow it, places the agent's orders on that demo account.

No PC? [Paper trading without one](ESTIMATES.md) works with estimated prices.

## Connect the PC

1. Install MetaTrader 5 from Exness and sign in to your demo account there. Use this name and password only in MetaTrader.
2. On the PC, open the dashboard, then **Settings > Exness prices > Download for Windows**.
3. Open the downloaded `exness-on.bat`. Windows may warn about a file from the internet: **More info > Run anyway**. The first time it may ask to install Python. Answer `y`.
4. Leave the window open. The dashboard shows **Live** within a few seconds. Closing the window stops the prices.

The file holds a private key for your agent. Do not share it. The program stops if the account is not an Exness demo account, and checks this again before every order. An earlier download can only read prices: download it again to use demo orders and backups.

## Start paper trading

1. **Settings > Trading mode > Demo auto trading.**
2. Switch on **New trading** at the bottom of the page.

Paper trades use simulated money and the balance, leverage, contract sizes and spread of your demo account. Nothing is sent to Exness unless you also turn on demo orders. The results are simulated and say nothing certain about real trading.

| | How it works |
|---|---|
| Entry | At the price you would get, with spread and slippage. Limit and stop orders wait. "Above X, cc, retest" waits for a candle to close beyond X and the price to return |
| Several targets | An equal part closes at each. When the position is too small to split, all of it closes at the first target reached |
| Stop | Your own distance. It moves to the entry at your breakeven point and is never moved back |
| Costs | Commission, slippage and overnight cost, in **Settings > Paper account** |
| Market closed, no prices | Nothing opens or closes. After a break, the prices in between are checked first |
| Channel updates | Applied to the matching trade. If several match, you choose |

**Replay:** open a signal in Live signals and choose **Replay on past prices** to see how it would have gone. The result is in Trade history. Replays do not touch the paper account.

## Orders on the demo account

1. In MetaTrader 5, switch on **Algo Trading** in the toolbar. The demo account must be of the hedging type, which is the usual one at Exness.
2. **Settings > Exness demo orders > Turn on demo orders.** A problem is shown there in plain words.

Each new paper trade is then also placed on the demo account. It gets its own risk check with the demo account's money, so its size can differ, or it can be refused while the paper trade opens.

| | How it works |
|---|---|
| Stop and target | Placed in MetaTrader 5 with the order, so they work even when the PC or the agent is off |
| Afterwards | Partial closes, breakeven and closing follow the paper trade. This needs the PC program |
| You close it in MetaTrader 5 | The agent records it. The paper trade goes on |
| No clear answer from MetaTrader 5 | The agent does not send the order again. It looks the trade up by its own number |
| Late order or moved price | Not placed |
| Another account signs in | Demo orders switch off |
| Turned off, or emergency stop | No new orders. Open demo trades keep their stop and are still looked after |

There is no way to trade a real account.
