# AurumDesk Agent

A trading agent that reads signals from Telegram, checks them against fixed risk rules, and trades them on a
**paper account**, at the prices of your Exness demo account, and on that demo account itself if you turn it on. It has no path to real money.

- [Exness prices, paper trading and demo orders](docs/EXNESS.md)
- [Backups and phone alerts](docs/CARE.md)
- [Telegram](docs/TELEGRAM.md)
- [Live streams](docs/YOUTUBE.md): Bullish Bull Master and Trade with Pat
- [Buy and sell areas](docs/AREAS.md): what they show and how well they work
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
