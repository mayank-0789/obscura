// Railway cron-trigger. Runs on a schedule (set the Cron Schedule on this
// service to `*/3 * * * *`), GETs each /api/cron/* endpoint on the deployed app
// with the shared Bearer secret, logs the outcome, then exits so Railway can
// schedule the next run. Zero dependencies — Node >=22 global fetch only.
//
// Required env vars (set on THIS service in Railway):
//   CRON_TARGET_URL  e.g. https://obscurapp.com   (the canonical app host — NOT
//                    the staging redirect, which would drop the auth header)
//   CRON_SECRET      must match the app env's CRON_SECRET

const BASE = process.env.CRON_TARGET_URL?.replace(/\/+$/, "");
const SECRET = process.env.CRON_SECRET;

if (!BASE || !SECRET) {
  console.error(
    "[cron-tick] missing env: CRON_TARGET_URL and CRON_SECRET are both required.",
  );
  process.exit(1);
}

// claim-daemon / reconcile each do bounded MPC work (~2 merchants, ~30s/claim),
// so give them a generous per-request timeout; monitor is read-only and fast.
const ENDPOINTS = [
  { path: "/api/cron/claim-daemon", timeoutMs: 150_000 },
  { path: "/api/cron/reconcile", timeoutMs: 150_000 },
  { path: "/api/cron/monitor", timeoutMs: 30_000 },
];

let anyFailed = false;

// Sequential on purpose: avoids running two MPC-heavy ticks against the single
// web instance at once. A typical run is ~1-2 min; if a slow tick ever runs past
// the 3-min interval, Railway just skips the next scheduled run (no stacking).
for (const { path, timeoutMs } of ENDPOINTS) {
  const url = `${BASE}${path}`;
  const startedAt = Date.now();
  try {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${SECRET}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await res.text()).slice(0, 300);
    const ms = Date.now() - startedAt;
    if (res.ok) {
      console.log(`[cron-tick] ${path} -> ${res.status} (${ms}ms) ${body}`);
    } else {
      anyFailed = true;
      console.error(`[cron-tick] ${path} -> ${res.status} (${ms}ms) ${body}`);
    }
  } catch (err) {
    anyFailed = true;
    const ms = Date.now() - startedAt;
    console.error(`[cron-tick] ${path} -> ERROR (${ms}ms) ${err?.message ?? err}`);
  }
}

// Non-zero exit surfaces the failed tick in Railway's run history without
// stopping the other endpoints (they all ran above).
process.exit(anyFailed ? 1 : 0);
