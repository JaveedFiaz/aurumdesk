# Backups and phone alerts

## Phone alerts

**Settings > Phone alerts > Turn on for this device**, then **Send a test alert**. Do it on each device.

On an iPhone or iPad, first open the agent in Safari, choose **Share > Add to Home Screen**, and open it from there.

You get an alert when a trade opens or closes, a signal needs your approval, the daily loss limit is reached, or the prices stop. Alerts travel encrypted through the push service of your browser's maker (Google, Apple, Mozilla or Microsoft).

## Backups

- **On your PC:** while `exness-on.bat` runs, it saves a backup every day in the folder `backups` next to its own files (`%LOCALAPPDATA%\AurumDesk`) and keeps the last 14.
- **By hand:** Settings > Backups > Download a backup now.

The file holds everything except who is signed in. It is encrypted with the agent's `ENCRYPTION_KEY`. **Without that key nobody can open it, you neither.** Keep a copy of the key in a password manager, away from the backups.

## Load a backup

Works only in a new, empty agent with the **same `ENCRYPTION_KEY`**.

1. Open the setup page of the new agent and choose the file under **Or load a backup of an earlier agent**.
2. Wait about a minute and sign in with your old name and password.
3. New trading and demo orders are off afterwards. Check the open trades, then turn them on.

### Move to a new database on Render

A free database is deleted after about 30 days.

1. Turn off **New trading** and download a backup.
2. In Render, create a new PostgreSQL database in the same region.
3. In the web service, replace `DATABASE_URL` with the internal address of the new database. Leave `ENCRYPTION_KEY` and `SETUP_CODE` as they are.
4. When the service runs again, open `https://ADDRESS/#setup=SETUP_CODE` and load the backup.
5. Delete the old database only after you have seen your data in the agent.
