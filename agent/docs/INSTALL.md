# Installation

## What you need

- Windows 11 with virtualisation enabled, 8 GB of memory (16 GB recommended) and 15 GB of free disk
- Docker Desktop. Nothing else is needed to run the agent.

## Install

1. Get the code: `git clone https://github.com/JaveedFiaz/aurumdesk.git`, or **Code > Download ZIP** on GitHub.
2. Open the `agent` folder and double-click `start.bat`. The first start builds the app and takes several minutes.
3. **Copy the new `.env` file somewhere safe.** It holds the database password and the key that will encrypt
   your saved credentials. Without it, an existing database cannot be opened.

To start the agent with Windows, turn on **Settings > General > Start Docker Desktop when you sign in**.
The agent then starts by itself, unless you last stopped it with `stop.bat`.

## Update

Get the new code and run `start.bat` again. Database changes are applied automatically.

## Change the port

Edit `AGENT_PORT` in `.env`, then run `start.bat`.

## Development without Docker for the app

Needs Node.js 22.12 or newer.

```
npm install
docker compose -f docker-compose.test.yml up -d --wait
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

`npm test` and `npm run test:e2e` share one throwaway database, so run them one after the other.

For live reload, fill in `.env` from `.env.example` (including the lines for running without Docker), then run
`npm run dev:api`, `npm run dev:worker` and `npm run dev:web` in three terminals and open http://localhost:4001.
