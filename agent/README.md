# AurumDesk Agent

A trading agent for this PC. It will read signals from Telegram and YouTube, check them
against fixed risk rules, and trade them on a **paper or Exness demo account only**.

**Today (Phase 6):** it reads messages and chart pictures from Telegram, checks them against your risk limits, matches updates to earlier signals
and asks you about anything unclear. It does not trade yet. To connect Telegram, see [docs/TELEGRAM.md](docs/TELEGRAM.md). See [PROJECT_STATUS.md](PROJECT_STATUS.md).

This folder is independent of the Pulse Scalper app in the rest of the repository.

## Start (Windows 11)

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and open it.
2. Double-click `check-pc.bat` to see whether the PC is ready.
3. Double-click `start.bat`. The dashboard opens at http://localhost:4000.
4. Create the owner account. Use a new password, not your Exness one.

To use it on your phone for free, see [docs/PHONE.md](docs/PHONE.md).

`stop.bat` stops the agent and keeps all data. More detail: [docs/INSTALL.md](docs/INSTALL.md),
[docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
