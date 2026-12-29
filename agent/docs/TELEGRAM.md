# Connect Telegram

There are two ways. You need only one.

- **Your own account** reads the channel by itself. Nobody has to help you.
- **A bot** sees only what you forward to it. It is slower for you, but it has no access to your account.

## With your own account

1. In a browser, open **my.telegram.org** and sign in with your phone number.
2. Choose **API development tools** and create an application. Any title and short name work; choose **Desktop**.
3. Copy the **API ID** and **API hash**.
4. In the dashboard, open **Signal sources > Your Telegram account**. Enter both and your phone number.
5. Telegram sends a code to your Telegram app. Enter it in the dashboard, and your two-step password if you have one.
6. Find the signal chat and press **Read this chat**.

Never put the code, the password or the API hash anywhere else, including a chat with an AI assistant.

**What it reads.** Only the chat you chose, and only messages sent after you chose it. It looks every three seconds. In a
group, only messages from administrators count. The agent has no function to send, change or delete anything.

**What to know first**

- The sign-in is stored encrypted in the agent's database, and the key is in the `.env` file of the agent's folder. Someone
  with both could use your whole Telegram account. Do not share the folder or its backups.
- Telegram offers this kind of access to everyone, but it can limit accounts it finds suspicious. A second Telegram account that
  is a member of the channel avoids that risk.
- A deleted message is not noticed. If the channel deletes a signal instead of cancelling it, the agent still has it.
- Check that the channel's own rules allow this.

**To stop**, press **Sign out**. You can also end **AurumDesk Agent** in Telegram under **Settings > Devices**.

**To try it safely**, choose **Saved Messages** first and send yourself a signal.

## With a bot


### 1. Create a bot

1. In Telegram, open **@BotFather**. Check for the blue verified mark.
2. Send `/newbot`, choose a name and a username.
3. Copy the token. Anyone who has it can control the bot, so do not share it or paste it into a chat.
4. In the dashboard, open **Signal sources**, paste the token and press **Connect**.

Use a new bot just for the agent. A bot can only be read by one program.

### 2. Choose how signals arrive

**Read the channel directly.** This is automatic, but only a channel administrator can set it up. They open the
channel, then **Administrators > Add administrator**, and add your bot. It needs no extra rights.

**Forward messages yourself.** This works without help from the channel.

1. Open a chat with your bot and press **Start**.
2. Forward each signal and update to it. The agent uses the original time, so an old signal counts as expired.
3. If the channel blocks forwarding, copy the text and send it to the bot. The time then counts from when you send it.

If a message was edited, forward it again. The agent treats it as the same message.

### 3. Allow it

The channel or chat appears in **Signal sources**. Press **Allow**, but only for ones you recognise: anyone can find a
bot and write to it. Messages sent before that are not kept.

## Charts

Send the original picture instead of a screenshot when you can; prices are then larger. For a chart that only exists in
WhatsApp, share it to Saved Messages or your bot, whichever the agent reads. The time then counts from when you send it.

## Check it

Send a test, then look at **Live signals > All messages**.

## Trade a picture you send yourself

Send a chart with a long or short box to your bot, in the private chat you allowed. It is traded without asking, in this order:

1. The price reaches the area.
2. A candle closes back out of it.
3. The price returns to the entry. Then the trade starts, with your own size and stop.

The candle length is the one on the chart, otherwise 15 minutes. After 24 hours without an entry the picture expires (**Risk management**).

The agent still asks when a price has no printed label, the market is not readable, the text and the chart disagree, the target is closer than your stop, or the chart says something it does not know, such as "wait for active". Pictures from channels and forwarded ones always ask. While Bullish Bull Master is live, pictures are refused, because the stream decides.

Switch it off under **Risk management > Trade the pictures I send to my bot**.

## A plan in your own words

Write to your bot like this. `M5` is the candle length, and without it 15 minutes are used.

```
Gold sell 3583.68 after candle close
SL 3593.68
TP 3567.09
M5
```

Nothing is placed ahead of time. A sell opens when a candle closes below its level, a buy when one closes above. The candle has to come
from the level and finish after your message. The stop is your own distance from the price you get. If the PC was off at that close, or the price
has already moved too far from it, the agent waits for the next close through the level and does not chase the price.

To wait for the price to come back to the level as well, switch off **Risk management > Enter at the candle close, without the retest**.
While it is on, the words "after retest" in a message or on a picture do not make the trade wait, and the signal says so.

Any other condition, such as "maybe" or "if the news is good", still is, and the question names the words that were not understood.

A new plan of your own is not held up by an older one that was never approved. The older one stays in Approvals with a note, or is
cancelled when the new one is the same trade. Your own waiting plans do not contradict each other, because the
candle close decides which one is traded. Your risk limits hold for all of them together. The same side at nearly the same price, closer
than the stop distance, may be a correction and still leads to a question. When you name no market and the price fits only one, that
one is used, and the signal says so.
