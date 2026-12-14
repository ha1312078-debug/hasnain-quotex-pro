# HASNAIN QUOTEX PRO

Complete, mobile-responsive, installable PWA with a real backend:
license system (7 / 30 / 90 days / lifetime), admin panel, user dashboard,
CALL / PUT / WAIT indicator analysis (RSI, EMA, MACD), signal strength,
signal history with timestamps, and a modular market-data layer.

## Honest data rules (built in, not optional)
- **DEMO mode** = simulated data, labelled "DEMO — SIMULATED" everywhere.
  Demo signals are for learning the interface only, never real trading.
- **LIVE mode** works only with a legitimate, authorized market-data
  provider configured on the server. Without one it shows **DATA UNAVAILABLE**.
- **OTC pairs** always show DATA UNAVAILABLE in live mode: OTC prices are
  generated inside the broker and no legitimate provider sells that feed.
  This app never fabricates a price.
- No profit or accuracy is guaranteed anywhere. Signal "strength" means
  how much the indicators agree — it is **not** a win probability.

## Run locally
```bash
node server.js
# open http://localhost:3000
```
No `npm install` needed (zero dependencies, Node >= 18).

Default admin (local testing only): username `admin`, password `ChangeMe123!`
**Change it before going public** via environment variables (below).

## First use
1. Login as admin → Admin Panel → Generate License Keys (plan, count, device limit).
2. Give a key to a user → they open the site → "Register with License" →
   username + password + key. License time starts at registration.
3. One account per license; device limit enforced at login.
4. Admin can activate / deactivate / revoke / unrevoke / set expiry /
   reset devices, and see all users, licenses and activity.

## Environment variables (server only — never in frontend)
| Variable | Purpose |
|---|---|
| `PORT` | Port (hosting sets this automatically) |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | Admin login (set a strong password!) |
| `MARKET_PROVIDER` / `MARKET_API_KEY` | Optional authorized data provider, e.g. `twelvedata` + your key |
| `DATA_DIR` | Folder for `db.json` (use a persistent disk path in production) |

See `.env.example`. Passwords are scrypt-hashed; session tokens are stored
hashed; license checks run server-side on every request.

## Database
Persistent JSON database at `data/db.json` (atomic writes) holding users,
licenses, sessions, signals and activity. For a bigger production deployment,
swap `loadDb/saveDb` in `server.js` for PostgreSQL/SQLite — the API stays the same.
**Important:** on free hosting without a persistent disk, the filesystem can
reset on redeploy — attach a persistent disk and set `DATA_DIR` to it, or
users/licenses will be lost.

## Deploy free (Render example)
1. Push this folder to a GitHub repo.
2. render.com → New → Web Service → connect the repo
   (or use the included `render.yaml` blueprint).
3. Build command: `echo ok` — Start command: `node server.js`
4. Environment variables: `ADMIN_USERNAME`, `ADMIN_PASSWORD` (strong!),
   optionally `MARKET_PROVIDER` + `MARKET_API_KEY`.
5. Deploy → you get a public HTTPS URL like
   `https://hasnain-quotex-pro.onrender.com` — works in Chrome/Kiwi on Android,
   and "Install App" appears for PWA install.
6. Add a persistent disk (paid on Render) + `DATA_DIR` for permanent data,
   or accept free-tier resets.

Railway / Fly.io / any Node host work the same way: `node server.js` + env vars.
HTTPS is provided by the host.

## Project structure
```
server.js          Backend API + auth + licenses + admin + static/PWA serving
src/market.js      Market-data layer (demo simulator, live provider adapter, RSI/EMA/MACD)
public/index.html  UI (auth, dashboard, admin)
public/styles.css  Dark premium responsive design
public/app.js      Frontend logic (every button wired to the API)
public/manifest.webmanifest, public/sw.js, public/icon.svg   PWA
render.yaml        One-click Render blueprint
.env.example       Environment variable template
data/db.json       Created at runtime (database)
```
