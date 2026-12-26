# AurumDesk Agent

A trading agent that reads signals from Telegram, checks them against fixed risk rules, and trades them on a
**paper account only**, at the prices of your Exness demo account. It has no path to real money.

- [Exness prices and paper trading](docs/EXNESS.md)
- [Telegram](docs/TELEGRAM.md)
- [One link for every device](docs/ONLINE.md), or [private phone access to your PC](docs/PHONE.md)
- [What is finished, tested and missing](PROJECT_STATUS.md)

This folder is independent of the Pulse Scalper app in the rest of the repository.

## Start (Windows 11)

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and open it.
2. Double-click `check-pc.bat` to see whether the PC is ready.
3. Double-click `start.bat`. The dashboard opens at http://localhost:4000.
4. Create the owner account. Use a new password, not your Exness one.

To use it on your phone for free, see [docs/PHONE.md](docs/PHONE.md).

`stop.bat` stops the agent and keeps all data. More detail: [docs/INSTALL.md](docs/INSTALL.md),
[docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
