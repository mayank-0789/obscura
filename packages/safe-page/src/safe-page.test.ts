import { createSocket } from "node:dgram";
import { once } from "node:events";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, devices, type Page } from "playwright-core";
import { beforeAll, expect, test, vi } from "vitest";
import { withWallets } from "./fake-wallets.ts";
import { headers } from "./headers.ts";
import { serve } from "./serve.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

beforeAll(() => {
  vi.stubEnv("NODE_ENV", "production");
});

const policy = headers["content-security-policy"] ?? "";
const without = (name: string) =>
  Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));

async function firstTitle(
  rules: Readonly<Record<string, string>>,
  prepare: (page: Page) => Promise<unknown> = async () => {},
  options = {},
) {
  await using stack = new AsyncDisposableStack();
  const site = await serve("apps/app", 0, rules);
  stack.defer(async () => site.close());
  const browser = await chromium.launch();
  stack.defer(async () => browser.close());
  const page = await browser.newPage(options);
  await withWallets(page, [{ name: "Phantom" }]);
  await prepare(page);
  await page.goto(site.url);
  const title = await page.getByRole("heading", { level: 1 }).innerText();
  return { title, looked: await page.evaluate(() => window.looked) };
}

test("the page opens with every rule in place", async () => {
  expect(await firstTitle(headers)).toEqual({
    title: "Which wallet is yours?",
    looked: true,
  });
});

test.concurrent.each([
  ["without the page policy", without("content-security-policy")],
  [
    "without the ban on raw web code",
    {
      ...headers,
      "content-security-policy": policy.replace(
        "; require-trusted-types-for 'script'",
        "",
      ),
    },
  ],
  ["without the connection list", without("connection-allowlist")],
  [
    "with calls allowed on the connection list",
    {
      ...headers,
      "connection-allowlist": "(response-origin); webrtc=allow",
    },
  ],
  ["without COOP", without("cross-origin-opener-policy")],
  ["without COEP", without("cross-origin-embedder-policy")],
])("%s the page stops and never looks for wallets", async (_, rules) => {
  expect(await firstTitle(rules)).toEqual({
    title: "This page isn't safe here",
    looked: false,
  });
});

test.each([
  ["a phone", devices["Pixel 7"], async () => {}],
  [
    "a browser that doesn't say what it is, like Firefox",
    {},
    async (page: Page) =>
      page.addInitScript(() => {
        Object.defineProperty(navigator, "userAgentData", { value: undefined });
      }),
  ],
  [
    "a browser without a parser to test",
    {},
    async (page: Page) =>
      page.addInitScript(() => {
        Object.defineProperty(window, "DOMParser", { value: undefined });
      }),
  ],
  [
    "a browser whose parser fails for another reason",
    {},
    async (page: Page) =>
      page.addInitScript(() => {
        DOMParser.prototype.parseFromString = () => {
          throw new Error("broken");
        };
      }),
  ],
  [
    "a browser that never answers the connection check",
    {},
    async (page: Page) =>
      page.addInitScript(() => {
        Object.defineProperty(
          RTCPeerConnection.prototype,
          "setLocalDescription",
          { value: async () => new Promise(() => {}) },
        );
      }),
  ],
])("%s is told so", async (_, options, prepare) => {
  expect((await firstTitle(headers, prepare, options)).title).toBe(
    "This page isn't safe here",
  );
});

test("inside another page it stops too", async () => {
  await using stack = new AsyncDisposableStack();
  const framed = policy.replace("frame-ancestors 'none'", "frame-src 'self'");
  const site = await serve("apps/app", 0, {
    ...headers,
    "content-security-policy": framed,
  });
  stack.defer(async () => site.close());
  const browser = await chromium.launch();
  stack.defer(async () => browser.close());
  const page = await browser.newPage();
  await page.goto(site.url);
  await page.getByText("You'll need a wallet first").waitFor();
  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.src = location.href;
    document.body.append(frame);
  });
  await page
    .frameLocator("iframe")
    .getByText("This page isn't safe here")
    .waitFor();
  expect(framed).not.toBe(policy);
});

test("every answer of the server carries exactly the rules we agreed on", async () => {
  const site = await serve("apps/app");
  const agreed = {
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
    "connection-allowlist": "(response-origin)",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
    "cross-origin-resource-policy": "same-origin",
  };
  expect(site.files.length).toBeGreaterThan(10);
  for (const [path, status] of [
    ...["", ...site.files].map((file) => [file, 200] as const),
    ["missing.js", 404] as const,
  ]) {
    const answer = await fetch(`${site.url}${path}`);
    expect(answer.status).toBe(status);
    const cached =
      status === 404
        ? {}
        : path === "" || path === "index.html"
          ? { "cache-control": "no-cache" }
          : { "cache-control": "max-age=31536000, immutable" };
    expect(Object.fromEntries(answer.headers)).toMatchObject({
      ...agreed,
      ...cached,
    });
    await answer.arrayBuffer();
  }
  const refused = await fetch(site.url, { method: "POST" });
  expect(refused.status).toBe(405);
  expect(Object.fromEntries(refused.headers)).toMatchObject(agreed);
  expect(new URL(site.url).hostname).toBe("localhost");
  await site.close();
});

const ways = {
  request: (at: string) => {
    void fetch(at, { mode: "no-cors" });
  },
  beacon: (at: string) => {
    navigator.sendBeacon(at, "secret");
  },
  socket: (at: string) => {
    new WebSocket(at.replace("http", "ws")).close();
  },
  picture: (at: string) => {
    new Image().src = at;
  },
  frame: (at: string) => {
    const frame = document.createElement("iframe");
    frame.src = at;
    document.body.append(frame);
  },
  form: (at: string) => {
    const form = document.createElement("form");
    form.action = at;
    form.target = "_blank";
    document.body.append(form);
    form.submit();
  },
  prefetch: (at: string) => {
    const link = document.createElement("link");
    link.rel = "prefetch";
    link.href = at;
    document.head.append(link);
  },
  preconnect: (at: string) => {
    const link = document.createElement("link");
    link.rel = "preconnect";
    link.href = at;
    document.head.append(link);
  },
  lookup: (at: string) => {
    const link = document.createElement("link");
    link.rel = "dns-prefetch";
    link.href = at;
    document.head.append(link);
  },
  call: async (at: string) => {
    const call = new RTCPeerConnection({
      iceServers: [{ urls: `stun:${new URL(at).host}` }],
    });
    call.createDataChannel("x");
    await call.setLocalDescription(await call.createOffer());
  },
  window: (at: string) => {
    window.open(`${at}?secret`);
  },
  leaving: (at: string) => {
    location.assign(`${at}?secret`);
  },
};

async function whatGetsOut(rules: Readonly<Record<string, string>>) {
  await using stack = new AsyncDisposableStack();
  const heard = new Set<string>();
  const hear = (text: string) => {
    const [, name] = /([a-z]+)\.(?:outside|unknown)\.test/.exec(text) ?? [];
    if (name !== undefined) heard.add(name);
  };
  const outside = createServer((request, response) => {
    hear(request.headers.host ?? "");
    response.end();
  });
  outside.listen(0, "127.0.0.1");
  await once(outside, "listening");
  stack.defer(() => {
    outside.closeAllConnections();
    outside.close();
  });
  const address = outside.address();
  if (address === null || typeof address === "string") throw new Error("port");
  const calls = createSocket("udp4", () => heard.add("call"));
  calls.bind(address.port, "127.0.0.1");
  await once(calls, "listening");
  stack.defer(() => {
    calls.close();
  });

  const site = await serve("apps/app", 0, rules);
  stack.defer(async () => site.close());
  const folder = stack.use(await mkdtempDisposable(join(tmpdir(), "out-")));
  const log = join(folder.path, "network.json");
  const context = await chromium.launchPersistentContext(folder.path, {
    channel: "chromium",
    args: [
      "--disable-popup-blocking",
      "--host-resolver-rules=MAP *.outside.test 127.0.0.1",
      `--log-net-log=${log}`,
    ],
  });
  const port = address.port.toString();
  await Promise.all(
    Object.entries(ways).map(async ([name, way]) => {
      const page = await context.newPage();
      await page.goto(site.url);
      const place = name === "lookup" ? "unknown" : "outside";
      await page
        .evaluate(way, `http://${name}.${place}.test:${port}/`)
        .catch(() => {});
    }),
  );
  await new Promise((done) => setTimeout(done, 1500));
  await context.close();
  for (const line of (await readFile(log, "utf8")).split("\n"))
    if (/"(?:host|group_id|hostname)":/.test(line)) hear(line);
  return [...heard].toSorted();
}

test("nothing gets out of the page on any way we know, and with the rules off every way is heard", async () => {
  const [safe, open] = await Promise.all([
    whatGetsOut(headers),
    whatGetsOut({}),
  ]);
  expect(open).toEqual(Object.keys(ways).toSorted());
  expect(safe).toEqual([]);
});

test("a page that comes back through the Back button loads itself again", async () => {
  await using stack = new AsyncDisposableStack();
  const site = await serve("apps/app");
  stack.defer(async () => site.close());
  const folder = stack.use(await mkdtempDisposable(join(tmpdir(), "back-")));
  const context = await chromium.launchPersistentContext(folder.path, {
    channel: "chromium",
    ignoreDefaultArgs: ["--disable-back-forward-cache"],
  });
  stack.defer(async () => context.close());
  const page = await context.newPage();
  await page.goto(site.url);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.evaluate(() => {
    addEventListener("pageshow", ({ persisted }) => {
      sessionStorage.setItem("kept", String(persisted));
    });
    window.calls = ["old page"];
  });
  await page.goto("about:blank");
  await page.goBack({ waitUntil: "commit" });
  await page.waitForFunction(() => !("calls" in window));
  await page.getByRole("heading", { level: 1 }).waitFor();
  expect(await page.evaluate(() => sessionStorage.getItem("kept"))).toBe(
    "true",
  );
});
