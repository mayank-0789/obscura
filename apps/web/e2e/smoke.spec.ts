import { test, expect, type APIRequestContext } from "@playwright/test";
import { createHmac } from "node:crypto";

// Properties that only exist once the whole app is assembled: server-side route
// guards, MDX rendering, the host-based docs router, and real status codes.

/** Mint a session the way lib/siws-session does, so authed routes are reachable
 *  without driving a wallet. Requires AUTH_SECRET from the local env. */
function mintSession(pubkey: string): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET not set — source apps/web/.env.local");
  const payload = { sub: pubkey, iat: Math.floor(Date.now() / 1000) };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

const PROTECTED_PAGES = [
  "/dashboard",
  "/merchants",
  "/merchants/dashboard",
  "/merchants/cashout",
  "/merchants/apis",
  "/merchants/settings",
  "/merchants/payments",
  "/agents/00000000-0000-0000-0000-000000000000",
];

const PROTECTED_APIS = [
  "/api/me",
  "/api/agents",
  "/api/merchants/me",
  "/api/merchants/me/balance",
  "/api/merchants/me/payouts",
  "/api/merchants/me/apis",
  "/api/merchants/me/keys",
];

test.describe("auth gates", () => {
  for (const path of PROTECTED_PAGES) {
    test(`${path} redirects an unauthenticated visitor`, async ({ request }) => {
      const res = await request.get(path, { maxRedirects: 0 });
      // The (user)/(merchant) layouts redirect before the shell renders.
      expect(res.status(), `${path} should not be publicly reachable`).toBe(307);
      expect(res.headers()["location"]).toContain("/");
    });
  }

  for (const path of PROTECTED_APIS) {
    test(`${path} answers 401 without a session`, async ({ request }) => {
      const res = await request.get(path);
      expect(res.status()).toBe(401);
    });
  }

  test("x402/sign refuses an unauthenticated POST", async ({ request }) => {
    const res = await request.post("/api/x402/sign", { data: {} });
    expect(res.status()).toBe(401);
  });

  test("an admin route refuses a wrong bearer token", async ({ request }) => {
    const res = await request.post("/api/admin/transactions/resolve", {
      headers: { authorization: "Bearer definitely-not-the-token" },
      data: { transactionId: "00000000-0000-0000-0000-000000000000", resolution: "confirm" },
    });
    // 503 when ADMIN_API_TOKEN is unset locally, 401 when set — never 200.
    expect([401, 503]).toContain(res.status());
  });
});

test.describe("public surfaces render", () => {
  test("landing page", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/Obscura/i);
    expect(await page.locator("body").innerText()).not.toContain("Application error");
  });

  test("demo page", async ({ page }) => {
    const res = await page.goto("/demo");
    expect(res?.status()).toBe(200);
  });

  const DOC_PATHS = [
    "/docs/agents/quickstart",
    "/docs/agents/install",
    "/docs/agents/flow",
    "/docs/agents/errors",
    "/docs/agents/reference",
    "/docs/agents/advanced",
    "/docs/merchants/quickstart",
    "/docs/merchants/install",
    "/docs/merchants/flow",
    "/docs/merchants/errors",
    "/docs/merchants/pricing",
    "/docs/merchants/receipts",
    "/docs/merchants/reference",
    "/docs/merchants/deploy",
    "/docs/concepts/x402",
    "/docs/concepts/mixer",
    "/docs/concepts/networks",
    "/docs/concepts/spend-caps",
  ];

  for (const path of DOC_PATHS) {
    test(`docs render: ${path}`, async ({ page }) => {
      const res = await page.goto(path);
      expect(res?.status(), `${path} should render`).toBe(200);
      const body = await page.locator("body").innerText();
      expect(body.length, `${path} looks empty`).toBeGreaterThan(200);
      expect(body).not.toContain("Application error");
    });
  }

  test("the mixer doc no longer cites a document that never existed", async ({ page }) => {
    await page.goto("/docs/concepts/mixer");
    const body = await page.locator("body").innerText();
    expect(body).not.toContain("UMBRA-DEPS");
    // ...and states operator visibility honestly.
    expect(body).toContain("derives every key");
  });
});

test.describe("public API", () => {
  test("attestation key is a well-formed base58 pubkey", async ({ request }) => {
    const res = await request.get("/api/attestation-key");
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.scheme).toBe("umbra-mixer-v1");
    expect(json.publicKey).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });

  test("SIWS nonce is bound to the configured origin, not the request host", async ({
    request,
  }) => {
    const res = await request.get("/api/auth/siws/nonce");
    expect(res.status()).toBe(200);
    const json = await res.json();
    // Derived from NEXT_PUBLIC_APP_URL — behind a proxy the request host is the
    // internal container, which the wallet would reject as a domain mismatch.
    expect(json.domain).toBe(new URL(process.env.NEXT_PUBLIC_APP_URL!).host);
    expect(json.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(json.chainId).toBe("devnet");
  });

  test("session endpoint reports unauthenticated by default", async ({ request }) => {
    const res = await request.get("/api/auth/session");
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ authenticated: false });
  });

  test("a forged session cookie is rejected", async ({ request }) => {
    const forged = "eyJzdWIiOiJoYWNrZXIiLCJpYXQiOjF9.not-a-valid-hmac";
    const res = await request.get("/api/auth/session", {
      headers: { cookie: `obscura_session=${forged}` },
    });
    expect(await res.json()).toMatchObject({ authenticated: false });
  });
});

test.describe("authenticated surface (minted session)", () => {
  // Each test uses its OWN wallet. These run fullyParallel and /api/auth/sync
  // creates a real row, so a shared identity makes the "unsynced" assertion race
  // whichever test happens to run first.
  const UNSYNCED = "11111111111111111111111111111111";
  const SYNCED = "So11111111111111111111111111111111111111112";
  const RENDER = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

  async function authed(request: APIRequestContext, path: string, wallet: string) {
    return request.get(path, {
      headers: { cookie: `obscura_session=${mintSession(wallet)}` },
    });
  }

  test("a validly-signed session is accepted, but an unsynced user still 404s", async ({
    request,
  }) => {
    const res = await authed(request, "/api/me", UNSYNCED);
    // The HMAC verifies, so this is no longer 401 — it becomes user_not_synced
    // until /api/auth/sync creates the row. That distinction is the point.
    expect(res.status()).toBe(404);
    expect((await res.json()).error).toBe("user_not_synced");
  });

  test("sync creates the user row, and /api/me then returns it", async ({ request }) => {
    const cookie = `obscura_session=${mintSession(SYNCED)}`;
    const sync = await request.post("/api/auth/sync", { headers: { cookie } });
    expect(sync.status()).toBe(200);

    const me = await request.get("/api/me", { headers: { cookie } });
    expect(me.status()).toBe(200);
    const { user } = await me.json();
    expect(user.authId).toBe(SYNCED);
  });

  test("dashboard renders once the session is valid", async ({ page, context }) => {
    await context.addCookies([
      {
        name: "obscura_session",
        value: mintSession(RENDER),
        domain: "localhost",
        path: "/",
      },
    ]);
    const res = await page.goto("/dashboard");
    expect(res?.status()).toBe(200);
    expect(await page.locator("body").innerText()).not.toContain("Application error");
  });
});
