# Troubleshooting

| What you see | What to do |
|---|---|
| "Docker Desktop is not running" | Open Docker Desktop, wait for "Engine running", run `start.bat` again. |
| "The .env file is missing but a database ... exists" | Put your saved copy of `.env` back in the `agent` folder. If it is lost, the old data cannot be opened with a new password. `docker compose down -v` erases it all, but Docker needs a `.env` to run that command, so ask for help first if the data matters. |
| "port is already allocated" | Another program uses port 4000. Change `AGENT_PORT` in `.env`, then run `start.bat`. |
| "Unknown host" in the browser | Open the agent as `http://localhost:4000`. Other names and addresses are refused on purpose. For your phone, see [PHONE.md](PHONE.md). |
| "Too many attempts" at sign-in | Wait one minute. |
| Telegram: "could not be reached" | Check the internet connection. Some countries and networks block Telegram; then the agent cannot use it either. |
| Telegram: "signed the agent out" | You ended the session in Telegram, or Telegram did. Press **Sign in again** in Signal sources. |
| Telegram: no code arrives | Look in the Telegram app itself, in the chat named Telegram. It usually comes there, not by SMS. |
| Telegram: "Another program is already reading this bot" | Give the agent its own bot, or stop the other program. |
| The channel does not appear | The bot must be added as an administrator, not a member. If it was added before you connected it, wait for the next channel message. |
| Background worker shows Down | `docker compose restart worker`, then `docker compose logs --tail 50 worker`. |
| Exness prices: the window says MetaTrader is not ready | Open MetaTrader 5 and sign in to the Exness demo account. The window tries again by itself. |
| Exness prices: "Not connected" | Open `exness-on.bat`. If the agent moved to another address, download it again from Settings. |
| Demo orders: "Problem" | Settings > Exness demo orders says what to do. Usually Algo Trading is off in MetaTrader 5, or the PC runs an earlier download. |
| No alerts on an iPhone | Add the agent to the Home Screen, open it from there and turn alerts on again. |
| No paper trades | Check that the mode is Demo auto trading and New trading is on. System logs says why a signal waits. |
| Live stream: a red message about the key | The YouTube key is wrong, or YouTube Data API v3 is not enabled for its project. |
| Live stream: no speech appears | Use Google Chrome on a computer and switch on "Also share tab audio" when you choose the tab. |
| Live stream: the box is not read | Make the video larger and choose a higher quality in YouTube. |
| A Telegram plan does not start | It waits for a candle to close beyond its level (and for the retest, if you chose that), or Bullish Bull Master is live. System logs says which. |
| Anything else | `docker compose logs --tail 100` in the `agent` folder. |

The agent reconnects to its database and queue by itself. After an interruption, System logs shows what was down and for how long.
