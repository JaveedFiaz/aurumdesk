# Project status

Updated 2026-12-25. Current state: **Phase 1 complete, waiting for review.**

| Phase | State |
|---|---|
| 1. Foundation | Done |
| 2. Signal engine (text to structured signal, validation, duplicates) | Next |
| 3. Telegram | Not started |
| 4. YouTube audio and chart analysis | Not started |
| 5. WhatsApp forwarding | Not started |
| 6. Risk engine | Not started (limits are stored and editable, not yet applied to anything) |
| 7. Paper trading | Not started |
| 8. Exness demo | Not started, depends on Exness (see below) |
| 9. Final dashboard | Started: Overview, Risk limits, System logs, Settings |
| 10. Reliability and deployment | Started: Docker, Windows scripts, restart recovery |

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

## Known limitations

- Demo auto trading and "New trading" are refused until paper trading exists (Phase 7).
- No password reset or extra-user screen yet.
- No backup script yet (Phase 10).
- AI models are not chosen. Run `check-pc.bat` and share the result before Phase 4.

## Needed from the owner

| For | What |
|---|---|
| Phase 2 | 10-20 real example messages, including updates and cancellations. Optional: an AI provider API key |
| Phase 3 | A bot from @BotFather. It reads the VIP channel only if a channel admin adds it as admin; otherwise messages are forwarded to it |
| Phase 4 | Permission from the channel owner to process the stream, or recordings you are allowed to use |
| Phase 5 | Nothing: messages are forwarded by hand |
| Phase 8 | Exness's written answer on whether your account can use the Trading API, whether demo accounts can, and whether AI-assisted automation is allowed |

Exness API access is unconfirmed. Secondary sources conflict, and one says it is limited to certain countries.
