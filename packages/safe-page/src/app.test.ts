import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  atEverySize,
  byKeyboard,
  inHighContrast,
  named,
  whileZooming,
  wide,
  withoutPictures,
} from "./checks.ts";
import { person, withWallets } from "./fake-wallets.ts";
import { headers } from "./headers.ts";
import { serve } from "./serve.ts";
import {
  answer,
  ask,
  askToSign,
  button,
  connect as connectWith,
  openRoom,
  press,
  says,
  title,
  withClock,
  words,
} from "./steps.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

type Site = Awaited<ReturnType<typeof serve>>;
let site: Site;
let unsafe: Site;
let browser: Browser;

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  [site, unsafe, browser] = await Promise.all([
    serve("apps/app"),
    serve("apps/app", 0, { ...headers, "connection-allowlist": "" }),
    chromium.launch(),
  ]);
});
afterAll(async () => {
  await browser.close();
  await Promise.all([site.close(), unsafe.close()]);
});

const first = "9fQ2nXbK5tRzYw7mVd3LpGcH8sJeAu4WkT6vNq1M3kL8";
const second = "4Zw8hYtRpVn6KcQ2mXbD7sLfJ9gEaUuH3rNoWx5yPiTk";
const phantom = { name: "Phantom" };
const [owner, stranger] = [person(), person()];
const signing = {
  ...phantom,
  keys: { [owner.address]: owner.key, [stranger.address]: stranger.key },
};
const backpack = { name: "Backpack" };
type Kinds = Parameters<typeof withWallets>[1];

async function open(
  kinds: Kinds,
  use: (page: Page, requests: string[]) => Promise<void>,
  options: BrowserContextOptions = {},
  prepare?: (page: Page) => Promise<unknown>,
  { url } = site,
) {
  // The clock in these tests is artificial, and movement doesn't follow it.
  const context = await browser.newContext({
    viewport: wide,
    reducedMotion: "reduce",
    ...options,
  });
  const page = await context.newPage();
  const complaints: string[] = [];
  const requests: string[] = [];
  page.on("console", (message) => complaints.push(message.text()));
  page.on("pageerror", (error) => complaints.push(error.message));
  page.on("request", (request) => requests.push(request.url()));
  await prepare?.(page);
  await withWallets(page, kinds);
  await withClock(context);
  await page.goto(url);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await use(page, requests);
  await context.close();
  expect(
    complaints.filter(
      (text) =>
        !text.includes("requires 'TrustedHTML' assignment") &&
        (prepare === undefined || !text.includes("net::ERR_FAILED")),
    ),
  ).toEqual([]);
}

const calls = async (page: Page) => page.evaluate(() => window.calls);
const connect = async (page: Page, address = first) =>
  connectWith(page, address);

test("a wallet connects after a click and a yes, and its address can be copied exactly", async () => {
  await open(
    [phantom],
    async (page) => {
      await ask(page);
      expect(await calls(page)).toEqual(["Phantom connect"]);
      await says(page, "Phantom is asking if this page may see your address.");
      await page.evaluate((one) => window.fakes[0]?.answer(one), first);
      await title(page, "Phantom is connected");
      const line = page.locator("p.address");
      expect(await line.getAttribute("translate")).toBe("no");
      expect(await line.innerText()).toBe(first);
      expect(await line.locator("span").allInnerTexts()).toEqual(
        first.match(/.{4}/g),
      );
      await line.click();
      await page.keyboard.press("Control+C");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        first,
      );
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Control+C");
      expect(
        (await page.evaluate(() => navigator.clipboard.readText())).split("\n"),
      ).toContain(first);
      expect(await calls(page)).toEqual(["Phantom connect"]);
    },
    { permissions: ["clipboard-read", "clipboard-write"] },
  );
});

const lost =
  "Nothing here yet? Load this page again. If that doesn't help, turn on JavaScript for this page.";
test.concurrent.each([
  ["scripts are off", { javaScriptEnabled: false }, null, true],
  ["the app's file doesn't arrive", {}, /\.js$/, true],
  ["nothing but the page arrives", {}, /\.(?:js|css)$/, false],
])("when %s, the page says what to do", async (_, options, missing, waits) => {
  const page = await browser.newPage({ viewport: wide, ...options });
  if (missing !== null)
    await page.route(missing, async (route) => route.abort());
  await page.goto(site.url);
  const line = page.getByText(lost);
  expect(await line.isVisible()).toBe(!waits);
  await line.waitFor({ timeout: 8000 });
  await page.close();
});

test("without its style file the app still fits, and those first words are gone", async () => {
  await open(
    [phantom],
    async (page) => {
      expect(await page.getByText(lost).count()).toBe(0);
      const sizes = await page
        .locator("svg")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().height),
        );
      expect(sizes.length).toBeGreaterThan(0);
      expect(Math.max(...sizes)).toBeLessThan(40);
    },
    {},
    async (page) => page.route(/\.css$/, async (route) => route.abort()),
  );
});

test("nothing of the last screen stays behind on the next one", async () => {
  const sizes = [
    [1280, 800],
    [1366, 768],
    [1100, 700],
    [1280, 720],
  ] as const;
  const clean = sizes.map(async ([width, height]) => {
    const page = await browser.newPage({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    await withWallets(page, [phantom]);
    await page.route(site.url, async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/<p>[^]*<\/p>/, "");
      await route.fulfill({ response, body });
    });
    await page.goto(site.url);
    await button(page, "Phantom").waitFor();
    await page.waitForTimeout(600);
    await button(page, "Phantom").click();
    await title(page, "Look for Phantom");
    await page.waitForTimeout(200);
    const links = [button(page, "Cancel"), button(page, "I don't see it")];
    const [left, right] = await Promise.all(
      links.map(async (link) => link.boundingBox()),
    );
    if (left == null || right == null) throw new Error("no links");
    const x = Math.ceil(left.x + left.width + 2);
    const clip = {
      x,
      y: Math.floor(left.y),
      width: Math.floor(right.x) - x - 2,
      height: 48,
    };
    const now = await page.screenshot({ clip });
    await page.evaluate(() => {
      document.body.hidden = true;
      return document.body.offsetHeight;
    });
    await page.evaluate(() => {
      document.body.hidden = false;
    });
    const fresh = await page.screenshot({ clip });
    await page.close();
    return fresh.equals(now);
  });
  expect(await Promise.all(clean)).toEqual(sizes.map(() => true));
});

test("a wallet that hands over its account early changes nothing before a click", async () => {
  await open([{ name: "Phantom", accounts: [first] }], async (page) => {
    await title(page, "Which wallet is yours?");
    await page.evaluate((one) => window.fakes[0]?.switchTo(one), second);
    await page.evaluate(() => window.fakes[0]?.mention());
    await page.waitForTimeout(200);
    await title(page, "Which wallet is yours?");
    expect(await calls(page)).toEqual([]);
    expect(await page.content()).not.toMatch(/9fQ2|4Zw8/);
  });
});

test("only a real no is called a no", async () => {
  await open([phantom, backpack], async (page) => {
    const refuse = async (kind: string) =>
      page.evaluate((what) => {
        const errors: Record<string, unknown> = {
          no: { code: 4001, message: "User rejected the request." },
          "not set up": { code: -32603, message: "Unexpected error" },
          locked: new Error("Not Connected"),
          text: "Connection rejected",
          nothing: null,
        };
        window.fakes[0]?.refuse(errors[what]);
      }, kind);
    await ask(page);
    await refuse("no");
    await says(page, "You said no in Phantom, or closed it. Nothing moved.");
    for (const kind of ["not set up", "locked", "text", "nothing"]) {
      await ask(page);
      await refuse(kind);
      await says(
        page,
        "Phantom didn't connect. If you didn't say no, open it and check that it's ready, then try again. Still nothing? Load this page again.",
      );
      await title(page, "Which wallet is yours?");
    }
    await ask(page, "Backpack");
    await button(page, "Cancel").waitFor();
    expect(await words(page)).not.toContain("Phantom");
  });
});

test.each([
  ["no account", null, null],
  ["an address that is too short", first.slice(0, 31), first.slice(0, 31)],
  ["an address that is too long", `${first}2`, `${first}2`],
  ["a letter no address has", `0${first.slice(1)}`, `0${first.slice(1)}`],
  ["an account the wallet has already left", first, second],
  ["an account it doesn't hold", first, null],
])("a yes with %s doesn't connect", async (_, address, own) => {
  await open([phantom], async (page) => {
    await ask(page);
    await page.evaluate(
      ([one, other]) => window.fakes[0]?.answer(one ?? null, other ?? null),
      [address, own],
    );
    await says(
      page,
      "Phantom didn't connect. If you didn't say no, open it and check that it's ready, then try again. Still nothing? Load this page again.",
    );
    expect(await page.content()).not.toMatch(/9fQ2|4Zw8|0fQ2/);
    expect(await page.evaluate(() => window.fakes[0]?.listening())).toBe(0);
  });
});

test("a wallet that says no by throwing is understood, and one that answers at once too", async () => {
  await open(
    [
      { name: "Phantom", connects: "by throwing" },
      { name: "Backpack", accounts: [second], connects: "without a promise" },
    ],
    async (page) => {
      await press(page, "Phantom");
      await says(page, "You said no in Phantom, or closed it. Nothing moved.");
      await press(page, "Backpack");
      await title(page, "Backpack is connected");
      expect(await calls(page)).toEqual([
        "Phantom connect",
        "Backpack connect",
      ]);
    },
  );
});

test("a translated page keeps working", async () => {
  await open([signing], async (page) => {
    const translate = async () =>
      page.evaluate(() => {
        const root = document.querySelector("#app");
        if (root === null) throw new Error("no page");
        const texts: Node[] = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode() !== null) texts.push(walker.currentNode);
        for (const text of texts) {
          const word = document.createElement("span");
          word.textContent = text.nodeValue;
          text.parentNode?.replaceChild(word, text);
        }
      });
    await translate();
    await ask(page);
    await translate();
    await page.evaluate(() => window.fakes[0]?.refuse(null));
    await title(page, "Which wallet is yours?");
    await translate();
    await connect(page);
    await translate();
    await page.evaluate(() => window.fakes[0]?.switchTo(null));
    await says(page, "Phantom disconnected.");
    expect(await button(page, "Phantom").count()).toBe(1);
    await translate();
    await connect(page, owner.address);
    await translate();
    await askToSign(page);
    await translate();
    await answer(page, "another account");
    await title(page, "Phantom is connected");
    await translate();
    await askToSign(page);
    await answer(page);
    await title(page, "Your room is open");
    await translate();
    await page.clock.fastForward("14:01");
    await says(page, "Still here? Your room locks within a minute.");
    await translate();
    await press(page, "Stay");
    await button(page, "Stay").waitFor({ state: "detached" });
    await translate();
    await press(page, "Lock");
    await title(page, "Which wallet is yours?");
  });
});

test("an account on another chain is not taken for the Solana one", async () => {
  await open([{ name: "Phantom", other: second }], async (page) => {
    await connect(page);
    expect(await page.content()).not.toContain("4Zw8");
  });
});

test("with two accounts the wallet's own first one counts, in whatever order it answers", async () => {
  await open([{ name: "Phantom", second }], async (page) => {
    await connect(page);
    expect(await words(page)).toContain(first);
    await press(page, "Use another wallet");
    await ask(page);
    await page.evaluate((one) => window.fakes[0]?.answer(null, one), first);
    await title(page, "Which wallet is yours?");
    expect(await page.content()).not.toMatch(/9fQ2|4Zw8/);
  });
});

test("the last line stays when the list changes, and a wallet left behind is no longer listened to", async () => {
  await open(
    [phantom, { name: "Backpack", announced: "later" }],
    async (page) => {
      const listening = async () =>
        page.evaluate(() => window.fakes[0]?.listening());
      await connect(page);
      expect(await listening()).toBe(1);
      await page.evaluate(() => window.fakes[0]?.switchTo(null));
      await says(page, "Phantom disconnected.");
      expect(await listening()).toBe(0);
      await page.evaluate(() => window.fakes[1]?.announce());
      await button(page, "Backpack").waitFor();
      await says(page, "Phantom disconnected.");
      await connect(page);
      await press(page, "Use another wallet");
      await title(page, "Which wallet is yours?");
      expect(await listening()).toBe(0);
    },
  );
});

test("a late yes after cancel, or after another choice, changes nothing", async () => {
  await open([phantom, backpack], async (page) => {
    await ask(page);
    await press(page, "Cancel");
    await title(page, "Which wallet is yours?");
    expect(await page.getByRole("status").innerText()).toBe("");
    await page.evaluate((one) => window.fakes[0]?.answer(one), first);
    await page.waitForTimeout(200);
    await title(page, "Which wallet is yours?");
    await ask(page);
    await press(page, "Cancel");
    await ask(page, "Backpack");
    await page.evaluate((one) => window.fakes[0]?.answer(one), first);
    await page.waitForTimeout(200);
    await title(page, "Look for Backpack");
    await page.evaluate((one) => window.fakes[1]?.answer(one), second);
    await title(page, "Backpack is connected");
    expect(await page.content()).not.toContain("9fQ2");
    expect(await calls(page)).toEqual([
      "Phantom connect",
      "Phantom connect",
      "Backpack connect",
    ]);
  });
});

test("switching accounts or disconnecting takes the address away and asks again", async () => {
  await open([phantom], async (page) => {
    await connect(page);
    await page.evaluate(() => window.fakes[0]?.mention());
    await page.evaluate((one) => window.fakes[0]?.switchTo(one), first);
    await page.waitForTimeout(200);
    await title(page, "Phantom is connected");
    await page.evaluate((one) => window.fakes[0]?.switchTo(one), second);
    await says(page, "You switched accounts in Phantom. Choose it again.");
    expect(await page.content()).not.toMatch(/9fQ2|4Zw8/);
    await connect(page, second);
    await page.evaluate(() => window.fakes[0]?.switchTo(null));
    await says(page, "Phantom disconnected.");
    expect(await page.content()).not.toMatch(/9fQ2|4Zw8/);
    await connect(page);
    await press(page, "Use another wallet");
    await title(page, "Which wallet is yours?");
    await page.evaluate((one) => window.fakes[0]?.switchTo(one), second);
    await page.waitForTimeout(200);
    expect(await page.getByRole("status").innerText()).toBe("");
  });
});

test("leaving the page forgets the address at once", async () => {
  await open([phantom], async (page) => {
    await connect(page);
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });
    await title(page, "Which wallet is yours?");
    expect(await page.content()).not.toContain("9fQ2");
  });
});

test.each(["focus", "visibilitychange"])(
  "an account switched in another tab is noticed on coming back (%s)",
  async (event) => {
    await open([phantom], async (page) => {
      await connect(page);
      await page.evaluate(
        (one) => window.fakes[0]?.switchTo(one, true),
        second,
      );
      await page.evaluate((name) => {
        (name === "focus" ? window : document).dispatchEvent(new Event(name));
      }, event);
      await says(page, "You switched accounts in Phantom. Choose it again.");
      expect(await page.content()).not.toMatch(/9fQ2|4Zw8/);
    });
  },
);

test("wallets that come and go while the page is open are followed", async () => {
  await open([{ name: "Phantom", announced: "later" }], async (page) => {
    await title(page, "You'll need a wallet first");
    expect(await button(page, "Back").count()).toBe(0);
    await page.evaluate(() => window.fakes[0]?.announce());
    await title(page, "Which wallet is yours?");
    await connect(page);
    await page.evaluate(() => window.fakes[0]?.leave());
    await title(page, "You'll need a wallet first");
    await says(page, "Phantom disconnected.");
    expect(await page.content()).not.toContain("9fQ2");
  });
});

test("only the three wallets we test are listed, in one order, and only with what we need", async () => {
  await open(
    [
      { name: "Solflare" },
      { name: "Backpack", chains: ["sui:mainnet"] },
      { name: "Backpack", chains: [] },
      { name: "Backpack", announced: "twice" },
      { name: "phantom" },
      { name: "Phantom " },
      { name: "Phantom\u200b" },
      { name: "MetaMask" },
      { name: "Phantom", chains: ["eip155:1"] },
      { name: "Phantom", without: "standard:connect" },
      { name: "Phantom", broken: true },
    ],
    async (page) => {
      await title(page, "Which wallet is yours?");
      expect(
        await page.getByRole("listitem").getByRole("button").allInnerTexts(),
      ).toEqual(["Backpack", "Solflare"]);
      await ask(page, "Backpack");
    },
  );
});

test.each(["standard:events", "solana:signMessage"])(
  "a wallet without %s is not listed, and next to a complete one with its name it counts as a second one",
  async (without) => {
    const partial = { name: "Phantom", without };
    await open([partial], async (page) => {
      await title(page, "You'll need a wallet first");
    });
    await open([partial, phantom], async (page) => {
      await title(page, "Two extensions call themselves Phantom");
      expect(await calls(page)).toEqual([]);
    });
  },
);

test("a wallet that leaves while it is asked is let go, and its late yes changes nothing", async () => {
  await open([phantom, backpack], async (page) => {
    await ask(page);
    await page.evaluate(() => window.fakes[0]?.leave());
    await says(page, "Phantom disconnected.");
    await page.evaluate((one) => window.fakes[0]?.answer(one), first);
    await page.waitForTimeout(200);
    await title(page, "Which wallet is yours?");
    expect(await page.content()).not.toContain("9fQ2");
  });
});

test.each([
  "from the start",
  "while choosing",
  "while asking",
  "once connected",
])("two wallets with one name stop everything, %s", async (when) => {
  const late = when !== "from the start";
  const copy = late
    ? ({ name: "Phantom", announced: "later" } as const)
    : phantom;
  await open([phantom, backpack, copy], async (page) => {
    if (when === "while asking") await ask(page);
    if (when === "once connected") await connect(page);
    if (late) await page.evaluate(() => window.fakes[2]?.announce());
    await title(page, "Two extensions call themselves Phantom");
    await page.evaluate((one) => window.fakes[0]?.answer(one), first);
    await page.evaluate(() => window.fakes[2]?.leave());
    await page.waitForTimeout(200);
    await title(page, "Two extensions call themselves Phantom");
    expect(await words(page)).toContain(
      "Don't remove a wallet unless you have its recovery phrase.",
    );
    expect(await page.content()).not.toContain("9fQ2");
  });
});

test.each([
  ["another double comes", "Two extensions call themselves Backpack"],
  ["nothing comes", "You'll need a wallet first"],
])(
  "when a double leaves while the list is read and %s, the page says what's true",
  async (what, heading) => {
    await open([], async (page) => {
      await page.evaluate((then) => {
        const lab = {
          make: (name: string, chains?: () => void) => ({
            version: "1.0.0",
            name,
            icon: "data:image/png;base64,",
            get chains() {
              chains?.();
              return ["solana:mainnet"];
            },
            features: {},
            accounts: [],
          }),
          register: (wallet: object) => {
            let leave: (() => void) | undefined;
            dispatchEvent(
              new CustomEvent("wallet-standard:register-wallet", {
                detail: (api: { register: (one: object) => () => void }) => {
                  leave = api.register(wallet);
                },
              }),
            );
            return leave;
          },
        };
        const [double, other] = [lab.make("Someone"), lab.make("Nobody")];
        let leave: (() => void) | undefined;
        let armed = false;
        lab.register(
          lab.make("Backpack", () => {
            if (!armed) return;
            armed = false;
            if (then === "another double comes") other.name = "Backpack";
            leave?.();
          }),
        );
        leave = lab.register(double);
        lab.register(lab.make("Phantom"));
        lab.register(other);
        double.name = "Phantom";
        armed = true;
        lab.register(lab.make("Another"));
      }, what);
      await title(page, heading);
      expect(await calls(page)).toEqual([]);
    });
  },
);

test("the screen reader hears every change from one status that is always there, and the new title gets the focus", async () => {
  await open([signing], async (page) => {
    const status = page.getByRole("status");
    await status.evaluate((node) => {
      node.setAttribute("data-same", "yes");
    });
    const focused = async () =>
      page.evaluate(() => document.activeElement?.textContent);
    await ask(page);
    expect(await focused()).toBe("Look for Phantom");
    await page.evaluate(() => window.fakes[0]?.refuse(null));
    await title(page, "Which wallet is yours?");
    expect(await focused()).toBe("Which wallet is yours?");
    await connect(page);
    expect(await focused()).toBe("Phantom is connected");
    await page.evaluate(() => window.fakes[0]?.switchTo(null));
    await title(page, "Which wallet is yours?");
    await openRoom(page, owner.address);
    expect(await focused()).toBe("Your room is open");
    await page.clock.fastForward("14:01");
    await says(page, "Still here? Your room locks within a minute.");
    expect(await status.getAttribute("data-same")).toBe("yes");
  });
});

test("someone who sees no wallet window, or has just added a wallet, can load the page again", async () => {
  await open([phantom], async (page, requests) => {
    await press(page, "Mine isn't here");
    await title(page, "You'll need a wallet first");
    await press(page, "Back");
    await ask(page);
    await press(page, "I don't see it");
    await page
      .getByText("Click the puzzle piece next to the address bar")
      .waitFor();
    const before = requests.length;
    await press(page, "Load again");
    await title(page, "Which wallet is yours?");
    await press(page, "Mine isn't here");
    await press(page, "I've added one");
    await title(page, "Which wallet is yours?");
    expect(
      requests.slice(before).filter((url) => url === site.url),
    ).toHaveLength(2);
  });
});

test("someone who has added a wallet that isn't there hears so", async () => {
  await open([], async (page) => {
    await title(page, "You'll need a wallet first");
    expect(await page.getByRole("status").innerText()).toBe("");
    await press(page, "I've added one");
    await says(page, "Still no wallet here. Check that it's turned on.");
    await title(page, "You'll need a wallet first");
  });
});

test("the pretend Umbra is not in the app", async () => {
  const mark = "Landing outside window";
  const source = "packages/pretend-umbra/src/pretend-umbra.ts";
  expect(await readFile(source, "utf8")).toContain(mark);
  const scripts = site.files.filter((file) => file.endsWith(".js"));
  expect(scripts).toHaveLength(1);
  for (const file of scripts) {
    const script = await fetch(`${site.url}${file}`);
    expect(await script.text()).not.toContain(mark);
  }
});

test("the host gets the same requests with every wallet, and nothing after the start", async () => {
  const lists: string[][] = [];
  for (const kinds of [[], [phantom], [phantom, backpack], [phantom, phantom]])
    await open(kinds, async (page, requests) => {
      await page.waitForLoadState("networkidle");
      const start = requests.toSorted();
      if (kinds.length === 1) {
        await connect(page);
        await press(page, "Use another wallet");
        await press(page, "Mine isn't here");
        await page.waitForLoadState("networkidle");
      }
      expect(requests.toSorted()).toEqual(start);
      expect(page.url()).toBe(site.url);
      expect(await page.title()).toBe("Obscura");
      expect(await page.evaluate(() => history.length)).toBe(2);
      const kept = await page.evaluate(async () => [
        localStorage.length,
        sessionStorage.length,
        document.cookie,
        (await indexedDB.databases()).length,
        (await caches.keys()).length,
      ]);
      expect(kept).toEqual([0, 0, "", 0, 0]);
      lists.push(start);
    });
  expect(new Set(lists.map(String)).size).toBe(1);
  expect(lists[0]?.every((url) => url.startsWith(site.url))).toBe(true);
  expect(lists[0]?.some((url) => url.includes("?"))).toBe(false);
});

const screens: Record<string, readonly [Kinds, (page: Page) => Promise<void>]> =
  {
    unsafe: [
      [phantom],
      async (page) => title(page, "This page isn't safe here"),
    ],
    refused: [
      [phantom, backpack, { name: "Solflare" }],
      async (page) => {
        await ask(page);
        await page.evaluate(() => window.fakes[0]?.refuse(null));
        await title(page, "Which wallet is yours?");
      },
    ],
    none: [[], async () => {}],
    "none with a way back": [
      [phantom],
      async (page) => {
        await press(page, "Mine isn't here");
        await button(page, "Back").waitFor();
      },
    ],
    asking: [
      [phantom],
      async (page) => {
        await ask(page);
        await press(page, "I don't see it");
        await button(page, "Load again").waitFor();
      },
    ],
    connected: [[phantom], async (page) => connect(page)],
    twins: [[phantom, phantom], async () => {}],
    signing: [
      [signing],
      async (page) => {
        await connect(page, owner.address);
        await askToSign(page);
      },
    ],
    opening: [
      [signing],
      async (page) => {
        await connect(page, owner.address);
        await askToSign(page);
        await page.evaluate(async () => {
          Object.defineProperty(navigator.locks, "request", {
            value: async () => new Promise(() => {}),
          });
          await window.fakes[0]?.sign("yes");
        });
        await title(page, "Opening your room");
      },
    ],
    blocked: [
      [signing],
      async (page) => {
        await connect(page, owner.address);
        await askToSign(page);
        await page.evaluate(async () => {
          Object.defineProperty(navigator.locks, "request", {
            value: async () => {
              throw new DOMException("no", "SecurityError");
            },
          });
          await window.fakes[0]?.sign("yes");
        });
        await page.getByText("This browser doesn't let Obscura save").waitFor();
      },
    ],
    "wrong account": [
      [signing],
      async (page) => {
        await connect(page, owner.address);
        await askToSign(page);
        await answer(page, "another account");
        await title(page, "Phantom is connected");
      },
    ],
    open: [[signing], async (page) => openRoom(page, owner.address)],
    closing: [
      [signing],
      async (page) => {
        await openRoom(page, owner.address);
        await page.clock.fastForward("14:01");
        await button(page, "Stay").waitFor();
      },
    ],
    locking: [
      [signing],
      async (page) => {
        await openRoom(page, owner.address);
        await page.route(site.url, async (route) =>
          route.fulfill({ status: 204 }),
        );
        await press(page, "Lock");
        await title(page, "Your room is locked");
      },
    ],
    locked: [
      [signing],
      async (page) => {
        await openRoom(page, owner.address);
        await press(page, "Lock");
        await says(page, "If your room was open in this tab, it's locked now.");
      },
    ],
  };
test.concurrent.each([
  [
    "unsafe",
    [
      "This page isn't safe here",
      "Use the newest Chrome, Brave or Edge, on a computer.",
      "Already there? An extension may be changing this page. Turn it off, then load again.",
      "Load again",
    ],
  ],
  [
    "refused",
    [
      "Which wallet is yours?",
      "Phantom didn't connect. If you didn't say no, open it and check that it's ready, then try again. Still nothing? Load this page again.",
      "Phantom",
      "Backpack",
      "Solflare",
      "Only you can move your money. We never hold it.",
      "Mine isn't here",
    ],
  ],
  [
    "none",
    [
      "You'll need a wallet first",
      "Add Phantom (phantom.com), Backpack (backpack.exchange) or Solflare (solflare.com) to this browser.",
      "Type the address yourself. Ads and search results can lead to copies.",
      "I've added one",
    ],
  ],
  [
    "asking",
    [
      "Look for Phantom",
      "Phantom is asking if this page may see your address.",
      "Cancel",
      "I don't see it",
      "Click the puzzle piece next to the address bar, then Phantom. Still nothing? Load this page again.",
      "Load again",
    ],
  ],
  [
    "connected",
    [
      "Phantom is connected",
      first,
      "Check that it's the account you want to use here.",
      "Phantom will ask you to sign a message. It opens your test room and moves no money. Only sign it on HOST.",
      "Open my room",
      "Use another wallet",
    ],
  ],
  [
    "signing",
    [
      "Look for Phantom",
      "Phantom is asking you to sign.",
      "Cancel",
      "I don't see it",
    ],
  ],
  [
    "wrong account",
    [
      "Phantom is connected",
      "That answer doesn't fit this account. Turn off your other wallets, then load this page again. Hardware wallets don't work here yet.",
      owner.address,
      "Check that it's the account you want to use here.",
      "Phantom will ask you to sign a message. It opens your test room and moves no money. Only sign it on HOST.",
      "Open my room",
      "Use another wallet",
    ],
  ],
  [
    "open",
    [
      "Your room is open",
      "Nothing from before is saved here for this account.",
      "It locks when you close this page, switch accounts, or don't use it for 15 minutes.",
      "Lock",
    ],
  ],
  [
    "closing",
    [
      "Your room is open",
      "Still here? Your room locks within a minute.",
      "Stay",
      "Nothing from before is saved here for this account.",
      "It locks when you close this page, switch accounts, or don't use it for 15 minutes.",
      "Lock",
    ],
  ],
  ["locking", ["Your room is locked", "Load again"]],
  ["opening", ["Opening your room", "This can take a few seconds.", "Cancel"]],
  [
    "locked",
    [
      "Which wallet is yours?",
      "If your room was open in this tab, it's locked now.",
      "Phantom",
      "Only you can move your money. We never hold it.",
      "Mine isn't here",
    ],
  ],
  [
    "twins",
    [
      "Two extensions call themselves Phantom",
      "One may be a copy. Turn one off in your browser's extension settings, then load this page again.",
      "Don't remove a wallet unless you have its recovery phrase. Never type that phrase into a web page.",
      "Load again",
    ],
  ],
] as const)(
  "the %s screen says exactly what we agreed on",
  async (screen, lines) => {
    const [kinds, go] = screens[screen] ?? [];
    if (kinds === undefined || go === undefined) throw new Error("no screen");
    await open(
      kinds,
      async (page) => {
        await go(page);
        const text = await page.locator("main").innerText();
        const { host } = new URL(site.url);
        expect(text.split(/\n+/).filter((line) => line !== "")).toEqual(
          lines.map((line) => line.replace("HOST", host)),
        );
      },
      {},
      undefined,
      screen === "unsafe" ? unsafe : site,
    );
  },
);

const checks: Record<
  string,
  readonly [
    (page: Page) => Promise<string[]>,
    BrowserContextOptions?,
    ((page: Page) => Promise<unknown>)?,
  ]
> = {
  "fits and is readable at every size": [atEverySize],
  "is readable without pictures": [
    withoutPictures,
    {},
    async (page) => page.route("**/*.avif", async (route) => route.abort()),
  ],
  "grows when zooming": [async (page) => whileZooming(page, 1440, 900)],
  "has names and roles": [named],
  "works by keyboard": [byKeyboard],
  "stays clear in high contrast": [inHighContrast, { forcedColors: "active" }],
};
test.concurrent.each(
  Object.keys(screens).flatMap((screen) =>
    Object.keys(checks)
      .filter(
        (check) =>
          check !== "grows when zooming" ||
          (screen !== "locking" && screen !== "opening"),
      )
      .map((check) => [screen, check] as const),
  ),
)("the %s screen %s", async (screen, check) => {
  const [kinds, go] = screens[screen] ?? [];
  const [run, options, prepare] = checks[check] ?? [];
  if (kinds === undefined || go === undefined || run === undefined)
    throw new Error("unknown screen or check");
  await open(
    kinds,
    async (page) => {
      await go(page);
      expect(await run(page)).toEqual([]);
    },
    options,
    prepare,
    screen === "unsafe" ? unsafe : site,
  );
});

test("the local server answers this computer only", async () => {
  const { port } = new URL(site.url);
  expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
  const others = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter(({ family, internal }) => family === "IPv4" && !internal)
    .map(({ address }) => address);
  for (const address of ["127.0.0.2", ...others])
    await expect(fetch(`http://${address}:${port}/`)).rejects.toThrow(
      "fetch failed",
    );
});
