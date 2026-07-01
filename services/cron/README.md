# obscura-cron

A tiny Railway **cron-trigger service**. Railway has no built-in "call my HTTP
route on a schedule" feature, and the always-on web service can't double as a
cron (a cron service must exit after each run), so this is a separate service
that fires the app's `/api/cron/*` endpoints on a schedule and exits.

It hits all three endpoints each tick (every 3 min):

- `GET /api/cron/claim-daemon` — claims merchant UTXOs
- `GET /api/cron/reconcile` — repairs stuck deposits/payouts (deposit-sweep fallback)
- `GET /api/cron/monitor` — read-only alerting on wedged money

Railway skips a tick if the previous run is still going, so the 3-min cadence
can't stack up overlapping runs.

Zero dependencies — Node >=22 global `fetch` only.

## Railway setup (one service per environment)

1. **New Service → GitHub Repo →** this repo.
2. **Settings → Source → Root Directory:** `services/cron`
3. **Settings → Source → Branch:** `main` (prod) — this service tracks whatever
   branch the environment it lives in deploys.
4. **Settings → Deploy → Start Command:** `npm start` (auto-detected from `package.json`).
5. **Settings → Deploy → Cron Schedule:** `*/3 * * * *`
6. **Variables:**
   - `CRON_TARGET_URL` = `https://obscurapp.com` (the **canonical** app host — not
     `staging.obscurapp.com`, whose 301 redirect would drop the `Authorization` header)
   - `CRON_SECRET` = **the same value as the web service's** `CRON_SECRET`

With a Cron Schedule set, Railway runs the container only on schedule and skips a
tick if the previous run is still going — safe, because each endpoint is bounded
per tick and lock-guarded.

## Local test

```sh
CRON_TARGET_URL="https://obscurapp.com" CRON_SECRET="<secret>" node cron-tick.mjs
```
