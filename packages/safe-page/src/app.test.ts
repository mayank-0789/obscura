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
import { withWallets } from "./fake-wallets.ts";
import { serve } from "./serve.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let site: Awaited<ReturnType<typeof serve>>;
let browser: Browser;

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  [site, browser] = await Promise.all([serve("apps/app"), chromium.launch()]);
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

const first = "9fQ2nXbK5tRzYw7mVd3LpGcH8sJeAu4WkT6vNq1M3kL8";
const second = "4Zw8hYtRpVn6KcQ2mXbD7sLfJ9gEaUuH3rNoWx5yPiTk";
const phantom = { name: "Phantom" };
const backpack = { name: "Backpack" };
type Kinds = Parameters<typeof withWallets>[1];

async function open(
  kinds: Kinds,
  use: (page: Page, requests: string[]) => Promise<void>,
  options: BrowserContextOptions = {},
  prepare?: (page: Page) => Promise<unknown>,
) {
  const context = await browser.newContext({ viewport: wide, ...options });
  const page = await context.newPage();
  const complaints: string[] = [];
  const requests: string[] = [];
  page.on("console", (message) => complaints.push(message.text()));
  page.on("pageerror", (error) => complaints.push(error.message));
  page.on("request", (request) => requests.push(request.url()));
  await prepare?.(page);
  await withWallets(page, kinds);
  await page.goto(site.url);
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

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function press(page: Page, name: string) {
  await button(page, name).waitFor();
  await page.waitForTimeout(520);
  await button(page, name).click();
}
const title = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
const says = async (page: Page, line: string) =>
  page.getByRole("status").getByText(line, { exact: true }).waitFor();
const calls = async (page: Page) => page.evaluate(() => window.calls);
const words = async (page: Page) =>
  page.evaluate(() => document.body.innerText);

async function ask(page: Page, name = "Phantom") {
  await press(page, name);
  await title(page, `Look for ${name}`);
}
async function connect(page: Page, address = first) {
  await ask(page);
  await page.evaluate((one) => window.fakes[0]?.answer(one), address);
  await title(page, "Phantom is connected");
}

test("a wallet connects after a click and a yes, and its address can be copied exactly", async () => {
  await open(
    [phantom],
    async (page) => {
      await ask(page);
      expect(await calls(page)).toEqual(["Phantom connect"]);
      await says(page, "Phantom is asking if this page may see your address.");
      await page.evaluate((one) => window.fakes[0]?.answer(one), first);
      await title(page, "Phantom is connected");
      const line = page.locator("[translate=no]");
      expect((await line.innerText()).replaceAll(/\s/g, "")).toBe(first);
      await line.click();
      await page.keyboard.press("Control+C");
      expect(
        (await page.evaluate(() => navigator.clipboard.readText())).trim(),
      ).toBe(first);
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
        "Phantom didn't connect. Open it and check that it's ready, then try again.",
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
  ["an address that isn't one", "not-an-address", "not-an-address"],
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
      "Phantom didn't connect. Open it and check that it's ready, then try again.",
    );
    expect(await page.content()).not.toMatch(/9fQ2|4Zw8|not-an/);
  });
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
    await says(page, "Phantom disconnected. Choose it again if you want.");
    expect(await page.content()).not.toMatch(/9fQ2|4Zw8/);
    await connect(page);
    await press(page, "Use another wallet");
    await title(page, "Which wallet is yours?");
    await page.evaluate((one) => window.fakes[0]?.switchTo(one), second);
    await page.waitForTimeout(200);
    expect(await page.getByRole("status").innerText()).toBe("");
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
    await says(page, "Phantom disconnected. Choose it again if you want.");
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

test("a wallet without events is not listed, and next to a complete one with its name it counts as a second one", async () => {
  const partial = { name: "Phantom", without: "standard:events" };
  await open([partial], async (page) => {
    await title(page, "You'll need a wallet first");
  });
  await open([partial, phantom], async (page) => {
    await title(page, "Two extensions call themselves Phantom");
    expect(await calls(page)).toEqual([]);
  });
});

test("a wallet that leaves while it is asked is let go, and its late yes changes nothing", async () => {
  await open([phantom, backpack], async (page) => {
    await ask(page);
    await page.evaluate(() => window.fakes[0]?.leave());
    await says(page, "Phantom disconnected. Choose it again if you want.");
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

test("the screen reader hears every change from one status that is always there, and the new title gets the focus", async () => {
  await open([phantom], async (page) => {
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
    await page.getByText("Click its icon next to the address bar.").waitFor();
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
    choose: [[phantom, backpack], async () => {}],
    refused: [
      [phantom, backpack, { name: "Solflare" }],
      async (page) => {
        await ask(page);
        await page.evaluate(() => window.fakes[0]?.refuse(null));
        await title(page, "Which wallet is yours?");
      },
    ],
    none: [[], async () => {}],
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
  };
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
    Object.keys(checks).map((check) => [screen, check] as const),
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
  );
});
