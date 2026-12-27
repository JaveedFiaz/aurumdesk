# Live streams: Bullish Bull Master and Trade with Pat

The agent tells you when a channel goes live. While you share the stream with it, it reads the chart and listens in Urdu, Hindi and English.

## Which source decides

| Trade | How it starts |
|---|---|
| Telegram plan | The price reaches the area, a candle closes back out of it, the price returns to the level. Then the trade starts. A message that says "now" starts at once |
| Bullish Bull Master is live | The stream decides. New Telegram trades are not taken and waiting plans pause until the stream ends. If a plan is entered live, the live entry replaces it |
| Trade with Pat | Only the stream |

Telegram messages that close a trade or move its stop still count while the stream is live. A waiting order that was already placed stays placed.

The retest rule can be switched off under **Risk management**.

## What counts as an entry

- **A box alone is never a trade.** It only supplies the entry, stop and target.
- The speaker says that they enter: "I'm buying now", "entry le li", "sell kar diya".
- "WAIT FOR ACTIVE" on the chart changes to "TRADE ACTIVE".
- "Can buy", "wait", "if it breaks" are only talk.
- Two boxes and no word about which one: the agent waits.
- No stop, spoken or drawn: no trade.

Every stream trade asks you first. **Trade without asking when it is clear** changes that for one channel. It then still asks when a price, the market or the direction is uncertain, or when the trade was already active when the agent first looked. All risk rules apply. Paper and demo only.

## Set it up once

1. Open [Google Cloud Console](https://console.cloud.google.com/), make a project, enable **YouTube Data API v3** and create an **API key**. It is free.
2. In the agent, open **Live stream** and save the key. It is stored encrypted.
3. Add both channels. Check the picture and handle, because names can be copied.

## Each time a channel is live

1. On a computer, open the stream in **Google Chrome**.
2. In another tab, open the agent's **Live stream** page. Choose whose stream it is and press **Share the stream**.
3. Choose the stream's tab and switch on **Also share tab audio**.
4. Keep both open, with the video large enough to read the prices.

A phone cannot share a stream. It can show alerts and approve trades.

## Good to know

- The agent does not download the stream: YouTube's terms do not allow it. It reads only what you share.
- Chrome sends the sound to Google to turn it into text. The chart is read in your browser. The agent keeps a picture only when there is a trade.
- Speech recognition makes mistakes, more so with mixed languages and music. Check some trades before you let it trade without asking.
- If the agent cannot reach YouTube for 15 minutes, Telegram trades continue.
- Ask the streamers before you copy their trades.
