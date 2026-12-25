# AurumDesk Agent

A trading agent for this PC. It will read signals from Telegram, YouTube and WhatsApp, check them
against fixed risk rules, and trade them on a **paper or Exness demo account only**.

**Today (Phase 2):** it reads a pasted signal message, checks it, matches updates to earlier signals
and asks you about anything unclear. It is not connected to a signal source and does not trade yet. See [PROJECT_STATUS.md](PROJECT_STATUS.md).

This folder is independent of the Pulse Scalper app in the rest of the repository.

## Start (Windows 11)

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and open it.
2. Double-click `check-pc.bat` to see whether the PC is ready.
3. Double-click `start.bat`. The dashboard opens at http://localhost:4000.
4. Create the owner account. Use a new password, not your Exness one.

`stop.bat` stops the agent and keeps all data. More detail: [docs/INSTALL.md](docs/INSTALL.md),
[docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
