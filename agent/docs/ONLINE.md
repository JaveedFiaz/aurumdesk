# Run the agent online

The whole agent can run on a hosting service, so one link works on every device. The steps are for [Render](https://render.com), with its free plans.

| Setting of the web service | Value |
|---|---|
| Repository, root directory | this one, `agent` |
| Runtime, start command | Docker, `node apps/api/dist/hosted.js` |
| Health check | `/api/health` |
| `DATABASE_URL`, `REDIS_URL` | internal addresses of a PostgreSQL 16+ and a Key Value service (no eviction) in the same region |
| `ENCRYPTION_KEY` | 32 random bytes in base64. Keep a copy |
| `SETUP_CODE` | at least 24 random characters |
| `RESET_CODE` | at least 24 other random characters. **Forgot username or password?** on the sign-in page asks for it |

Open `https://ADDRESS/#setup=SETUP_CODE` once and create the owner account. Without the code nobody can create it, and afterwards the code does nothing.

## What protects it

HTTPS only, sign-in for everything except the health check, a limit on wrong passwords, secure cookies, only the service's own address accepted, saved credentials encrypted. Use a long password that you use nowhere else.

## Limits of the free plans

- The service sleeps after about 15 minutes without visitors. The next visit takes about a minute. While asleep it does **not** read Telegram or trade. Prices from your PC keep it awake. So does `KEEP_AWAKE=1`, where the service visits itself.
- All free services of one account share 750 hours a month.
- A free database is deleted after about 30 days, unless you upgrade it. [Move to a new one](CARE.md) with a backup before that.
- Do not run the PC version and the online version with the same Telegram account at the same time. They do not share data.
