import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { allLoaded } from "./checks.ts";
import { person, withWallets } from "./fake-wallets.ts";
import { serve } from "./serve.ts";
import {
  answer,
  askToSign,
  button,
  connect,
  openRoom,
  press,
  says,
  title,
  withClock,
  withTools,
  words,
} from "./steps.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let site: Awaited<ReturnType<typeof serve>>;
let browser: Browser;
beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  [site, browser] = await Promise.all([
    serve("apps/app"),
    chromium.launch({
      channel: "chromium",
      ignoreDefaultArgs: ["--disable-back-forward-cache"],
    }),
  ]);
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

const [first, second] = [person(), person()];
const keys = { [first.address]: first.key, [second.address]: second.key };
const phantom = { name: "Phantom", keys };
type Kinds = Parameters<typeof withWallets>[1];

type Step = "verify" | "grant" | "importKey" | "deriveKey" | "encrypt";
declare global {
  interface Window {
    given: Uint8Array[];
    waiting: (() => void)[];
    slow: "" | Step;
    sawTitle: (title: string) => void;
    turned: boolean;
    pause: (step: Step) => Promise<void>;
    full: boolean;
    stuck: boolean;
    keysMade: number;
    onPut: (request: IDBRequest) => void;
  }
}

const start = new Date("2027-03-04T09:12:10Z");
// The clock in these tests is artificial, and movement doesn't follow it.
const inKolkata = {
  timezoneId: "Asia/Kolkata",
  reducedMotion: "reduce",
} as const;

async function visit(context: BrowserContext, kinds: Kinds = [phantom]) {
  const page = await context.newPage();
  await withWallets(page, kinds);
  await page.goto(site.url);
  await page.getByRole("heading", { level: 1 }).waitFor();
  return page;
}

async function prepare(context: BrowserContext) {
  await withTools(context);
  await context.addInitScript(() => {
    if (!isSecureContext) return;
    window.given = [];
    window.waiting = [];
    window.slow = "";
    window.full = false;
    window.stuck = false;
    window.keysMade = 0;
    window.onPut = () => {};
    const { subtle } = crypto;
    const { wrap } = window.tools;
    wrap(subtle, "importKey", async (call, [, bytes, use]) => {
      if (use === "HKDF" && bytes instanceof Uint8Array) {
        window.given.push(bytes);
        await window.pause("importKey");
      }
      return call();
    });
    wrap(subtle, "verify", async (call, [, , bytes]) => {
      if (bytes instanceof Uint8Array) window.given.push(bytes);
      await window.pause("verify");
      return call();
    });
    window.pause = async (step) => {
      if (window.slow === step)
        await new Promise<void>((go) => {
          window.waiting.push(go);
        });
    };
    for (const step of ["deriveKey", "encrypt"] as const)
      wrap(subtle, step, async (call) => {
        if (step === "deriveKey") window.keysMade++;
        await window.pause(step);
        return call();
      });
    wrap(navigator.locks, "request", (call, input) => {
      const [, , granted] = input;
      if (typeof granted === "function")
        input[2] = async (...given: unknown[]) => {
          await window.pause("grant");
          const held: unknown = await Reflect.apply(granted, undefined, given);
          return held;
        };
      return call();
    });
    wrap(indexedDB, "open", (call) =>
      window.stuck ? new EventTarget() : call(),
    );
    wrap(IDBObjectStore.prototype, "put", (call) => {
      const request = call();
      if (!(request instanceof IDBRequest)) return request;
      if (window.full)
        request.addEventListener("success", () => {
          request.transaction?.abort();
        });
      queueMicrotask(() => window.onPut(request));
      return request;
    });
  });
  await withClock(context, start);
}

async function open(
  use: (page: Page, context: BrowserContext) => Promise<void>,
  kinds: Kinds = [phantom],
) {
  const context = await browser.newContext(inKolkata);
  await prepare(context);
  const complaints: string[] = [];
  context.on("console", (message) => {
    if (!message.location().url.endsWith("/favicon.ico"))
      complaints.push(message.text());
  });
  context.on("weberror", (error) => complaints.push(error.error().message));
  await use(await visit(context, kinds), context);
  await context.close();
  expect(
    complaints.filter(
      (text) => !text.includes("requires 'TrustedHTML' assignment"),
    ),
  ).toEqual([]);
}

const entries = async (page: Page) =>
  page.evaluate(async () =>
    (await window.tools.entries()).map(({ value }) =>
      value instanceof ArrayBuffer ? String(new Uint8Array(value)) : "open",
    ),
  );
const holders = async (page: Page) =>
  page.evaluate(async () => (await navigator.locks.query()).held?.length ?? 0);
const signatures = async (page: Page) =>
  page.evaluate(() => {
    const all = [...window.returned, ...window.given];
    const left = all.filter((one) => one.some((byte) => byte > 0));
    return { seen: all.length, left: left.length };
  });
const isLocked = async (page: Page) => {
  await title(page, "Which wallet is yours?");
  await says(page, "If your room was open in this tab, it's locked now.");
  return (await button(page, "Lock").count()) === 0;
};
const nothing = "Nothing from before is saved here for this account.";
const minute = 60_000;

test("one click and one signature open the room, and it remembers when it was opened here", async () => {
  await open(async (page) => {
    const requests: string[] = [];
    await connect(page, first.address);
    page.on("request", (request) => requests.push(request.url()));
    expect(await page.evaluate(() => window.signed)).toEqual([]);
    await askToSign(page);
    await says(page, "Phantom is asking you to sign.");
    expect(await page.evaluate(() => window.signed)).toEqual([
      {
        address: first.address,
        message: `Obscura test room\n\nSigning this opens your test room. It moves no money.\n\nOnly sign it on ${new URL(site.url).origin}`,
      },
    ]);
    expect(await entries(page)).toEqual([]);
    await answer(page);
    await title(page, "Your room is open");
    expect(await words(page)).toContain(nothing);
    expect(await signatures(page)).toEqual({ seen: 3, left: 0 });
    expect(requests).toEqual([]);
    expect(
      await page.evaluate(async () =>
        (await indexedDB.databases()).map(({ name }) => name),
      ),
    ).toEqual(["obscura"]);
    expect(
      await page.evaluate(() => [localStorage.length, sessionStorage.length]),
    ).toEqual([0, 0]);
    expect(await page.evaluate(() => window.calls)).toEqual([
      "Phantom connect",
      "Phantom signMessage",
    ]);
    await press(page, "Lock");
    expect(await isLocked(page)).toBe(true);
    await page.clock.fastForward("03:00:00");
    await openRoom(page, first.address);
    expect(await words(page)).toContain(
      "You last opened it here on 4 March 2027 at 14:42.",
    );
    expect(await page.locator("main [translate=no]").allInnerTexts()).toEqual([
      "4 March 2027 at 14:42",
    ]);
    expect(await entries(page)).toHaveLength(1);
  });
});

test("when a room locks, the host sees only that the page is loaded again", async () => {
  await open(async (page) => {
    const asked: Record<string, unknown>[] = [];
    await page.route("**", async (route) => {
      const request = route.request();
      const headers = await request.allHeaders();
      delete headers["cache-control"];
      if (request.isNavigationRequest() && headers["referer"] === site.url)
        delete headers["referer"];
      asked.push({
        url: request.url(),
        method: request.method(),
        body: request.postData(),
        headers,
      });
      await route.continue();
    });
    const loads = async () => {
      await title(page, "Which wallet is yours?");
      await allLoaded(page);
      return asked.splice(0);
    };
    await page.reload();
    const before = await loads();
    await openRoom(page, first.address);
    expect(asked).toEqual([]);
    await press(page, "Lock");
    expect(await loads()).toEqual(before);
    expect(before[0]).toMatchObject({ url: site.url, body: null });
  });
});

test.concurrent.each([
  ["another account", "That answer doesn't fit this account."],
  ["a message changed in place", "That answer doesn't fit this account."],
  ["a changed message", "That answer doesn't fit this account."],
  ["no signature", "Phantom didn't sign."],
  ["text for a signature", "Phantom didn't sign."],
  ["nothing", "Phantom didn't sign."],
] as const)(
  "an answer with %s keeps the room shut and says why",
  async (how, line) => {
    await open(async (page) => {
      await connect(page, first.address);
      await askToSign(page);
      await answer(page, how);
      await page.getByRole("status").getByText(line).waitFor();
      await title(page, "Phantom is connected");
      expect(await entries(page)).toEqual([]);
      expect(await holders(page)).toBe(0);
      expect((await signatures(page)).left).toBe(0);
      await askToSign(page);
      await answer(page);
      await title(page, "Your room is open");
    });
  },
);

test("Backpack answering in place of Phantom keeps the room shut", async () => {
  await open(
    async (page) => {
      await connect(page, first.address);
      await page.evaluate(() => window.fakes[1]?.takeOver());
      await askToSign(page);
      await page.evaluate(async () => window.fakes[1]?.sign("another account"));
      await page.getByText("That answer doesn't fit this account").waitFor();
      await title(page, "Phantom is connected");
      expect(await entries(page)).toEqual([]);
    },
    [phantom, { name: "Backpack", keys }],
  );
});

test("only a real no is called a no", async () => {
  await open(async (page) => {
    await connect(page, first.address);
    for (const [kind, line] of [
      ["no", "You said no in Phantom, or closed it. Nothing moved."],
      ["closed", "Phantom didn't sign."],
      ["nothing", "Phantom didn't sign."],
    ] as const) {
      await askToSign(page);
      await page.evaluate((what) => {
        const errors = {
          no: { code: 4001 },
          closed: new Error("Plugin Closed"),
          nothing: undefined,
        };
        window.fakes[0]?.refuseToSign(errors[what]);
      }, kind);
      await page.getByRole("status").getByText(line).waitFor();
      await title(page, "Phantom is connected");
    }
    expect(await entries(page)).toEqual([]);
  });
});

test("a late signature after cancel opens nothing", async () => {
  await open(async (page) => {
    await connect(page, first.address);
    await askToSign(page);
    await press(page, "Cancel");
    await title(page, "Phantom is connected");
    expect(await page.getByRole("status").innerText()).toBe("");
    await answer(page);
    await page.waitForTimeout(300);
    await title(page, "Phantom is connected");
    expect(await entries(page)).toEqual([]);
    expect((await signatures(page)).left).toBe(0);
    expect(await holders(page)).toBe(0);
  });
});

test.each([
  ["and the wallet says so", false],
  ["and the wallet doesn't say so", true],
])("switching accounts while signing opens nothing, %s", async (_, quietly) => {
  await open(async (page) => {
    await connect(page, first.address);
    await askToSign(page);
    await page.evaluate(
      ([one, silent]) => window.fakes[0]?.switchTo(one, silent),
      [second.address, quietly] as const,
    );
    await answer(page);
    await says(page, "You switched accounts in Phantom. Choose it again.");
    expect(await entries(page)).toEqual([]);
    expect(await holders(page)).toBe(0);
    expect((await signatures(page)).left).toBe(0);
  });
});

async function pausedWhileOpening(page: Page, step: Step = "deriveKey") {
  await connect(page, first.address);
  await askToSign(page);
  await page.evaluate((one) => {
    window.slow = one;
  }, step);
  await answer(page);
  await page.waitForFunction(() => window.waiting.length === 1);
  await title(page, "Opening your room");
  await says(page, "This can take a few seconds.");
}
const goOn = async (page: Page) =>
  page.evaluate(() => {
    window.slow = "";
    for (const go of window.waiting) go();
  });

test.each([
  ["verify", 0],
  ["deriveKey", 0],
  ["encrypt", 1],
] as const)(
  "an account switched after signing (%s) opens nothing, not even for a moment",
  async (step, saved) => {
    await open(async (page) => {
      const titles: string[] = [];
      await page.exposeFunction("sawTitle", (one: string) => titles.push(one));
      await pausedWhileOpening(page, step);
      await page.evaluate(() => {
        new MutationObserver(() => {
          window.sawTitle(document.querySelector("h1")?.textContent ?? "");
        }).observe(document.body, { childList: true, subtree: true });
      });
      await page.evaluate(
        (one) => window.fakes[0]?.switchTo(one, true),
        second.address,
      );
      await goOn(page);
      await title(page, "Which wallet is yours?");
      expect(titles).not.toContain("Your room is open");
      expect((await entries(page)).length).toBeLessThanOrEqual(saved);
      expect(await holders(page)).toBe(0);
    });
  },
);

test.each([
  ["cancel", "verify"],
  ["cancel", "grant"],
  ["cancel", "importKey"],
  ["cancel", "deriveKey"],
  ["cancel", "encrypt"],
  ["freeze", "deriveKey"],
  ["pagehide", "deriveKey"],
  ["pagehide", "encrypt"],
] as const)(
  "%s while the box is being opened (%s) gives the room back and writes nothing",
  async (how, step) => {
    await open(async (page) => {
      await pausedWhileOpening(page, step);
      expect(await holders(page)).toBe(step === "verify" ? 0 : 1);
      const made = await page.evaluate(() => window.keysMade);
      if (how === "cancel") await press(page, "Cancel");
      else
        await page.evaluate((name) => {
          (name === "freeze" ? document : window).dispatchEvent(
            new Event(name),
          );
        }, how);
      const stillAsking = step === "grant" ? 1 : 0;
      await expect.poll(async () => holders(page)).toBe(stillAsking);
      await goOn(page).catch(() => {});
      await expect.poll(async () => holders(page)).toBe(0);
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => window.keysMade)).toBeLessThanOrEqual(
        made,
      );
      expect(await holders(page)).toBe(0);
      expect(await entries(page)).toEqual([]);
      expect(await button(page, "Lock").count()).toBe(0);
    });
  },
);

test.each([
  ["handed over", "takes it back", 0],
  ["accepted", "comes too late for it", 1],
] as const)(
  "a cancel when the save was %s %s, and the room stays shut",
  async (when, _, most) => {
    await open(async (page) => {
      await pausedWhileOpening(page, "encrypt");
      await page.clock.fastForward(500);
      await page.evaluate((moment) => {
        window.onPut = (request) => {
          const cancel = [...document.querySelectorAll("button")].find(
            ({ textContent }) => textContent === "Cancel",
          );
          if (moment === "handed over") cancel?.click();
          else
            request.addEventListener("success", () =>
              setTimeout(() => cancel?.click()),
            );
        };
      }, when);
      await goOn(page);
      await title(page, "Phantom is connected");
      await page.waitForTimeout(300);
      expect((await entries(page)).length).toBeLessThanOrEqual(most);
      expect(await holders(page)).toBe(0);
    });
  },
);

test("a save that takes longer than three seconds is never saved later", async () => {
  await open(async (page) => {
    await pausedWhileOpening(page, "encrypt");
    await title(page, "Your room is open");
    expect(await words(page)).toContain("couldn't read or save your data");
    await goOn(page);
    await page.waitForTimeout(300);
    expect(await entries(page)).toEqual([]);
  });
});

test("a full disk or a missing one never keeps the room shut, and the page says so", async () => {
  const trouble =
    "This browser couldn't read or save your data. If your disk is full, free up some space.";
  await open(async (page) => {
    await page.evaluate(() => {
      window.full = true;
    });
    await openRoom(page, first.address);
    expect(await words(page)).toContain(trouble);
    expect(await entries(page)).toEqual([]);
    await press(page, "Lock");
    expect(await isLocked(page)).toBe(true);
    await page.evaluate(() => {
      Object.defineProperty(window, "indexedDB", { value: undefined });
    });
    await openRoom(page, first.address);
    expect(await words(page)).toContain(trouble);
  });
});

test("a disk that never answers doesn't keep the room shut either", async () => {
  await open(async (page) => {
    await page.evaluate(() => {
      window.stuck = true;
    });
    await openRoom(page, first.address);
    expect(await words(page)).toContain("couldn't read or save your data");
  });
});

test.each(["verify", "grant", "importKey", "deriveKey", "encrypt"] as const)(
  "a computer that slept while the room was opening (%s) finds it locked",
  async (step) => {
    await open(async (page) => {
      await pausedWhileOpening(page, step);
      const now = await page.evaluate(() => Date.now());
      await page.clock.pauseAt(now + 1000);
      await page.clock.setSystemTime(now + 16 * minute);
      await goOn(page);
      expect(await isLocked(page)).toBe(true);
    });
  },
);

test("time that passed in a cancelled try doesn't count for the next one", async () => {
  await open(async (page) => {
    await pausedWhileOpening(page, "verify");
    await page.clock.fastForward(10 * minute);
    await press(page, "Cancel");
    await goOn(page);
    await askToSign(page);
    await answer(page);
    await title(page, "Your room is open");
    await page.clock.fastForward(10 * minute);
    await title(page, "Your room is open");
    expect(await page.getByRole("status").innerText()).toBe("");
  });
});

test("a room that opens just before the time is up asks at once", async () => {
  await open(async (page) => {
    await pausedWhileOpening(page);
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 1000);
    await page.clock.setSystemTime(now + 14 * minute + 1000);
    await goOn(page);
    await title(page, "Your room is open");
    await says(page, "Still here? Your room locks within a minute.");
    expect(await button(page, "Stay").count()).toBe(1);
  });
});

test("when the server doesn't give the page again, it stays locked and can be loaded later", async () => {
  await open(async (page) => {
    await openRoom(page, first.address);
    await page.route(site.url, async (route) => route.fulfill({ status: 204 }));
    await press(page, "Lock");
    await title(page, "Your room is locked");
    expect(await page.evaluate(() => window.fakes[0]?.listening())).toBe(0);
    await page.evaluate((one) => {
      window.fakes[0]?.switchTo(one);
    }, second.address);
    await page.clock.fastForward(20 * minute);
    expect((await page.locator("main").innerText()).split(/\n+/)).toEqual([
      "Your room is locked",
      "Load again",
    ]);
    expect(await holders(page)).toBe(0);
    await page.unroute(site.url);
    await press(page, "Load again");
    expect(await isLocked(page)).toBe(true);
  });
});

test("a changed entry is called unreadable and left as it is, and another wallet can't open it", async () => {
  await open(async (page) => {
    const flip = async () =>
      page.evaluate(async () => {
        const [entry] = await window.tools.entries();
        if (!(entry?.value instanceof ArrayBuffer)) throw new Error("open");
        const bytes = new Uint8Array(entry.value);
        bytes[20] = (bytes[20] ?? 0) ^ 1;
        await window.tools.put(entry.name, entry.value);
      });
    const again = async (address: string) => {
      await press(page, "Lock");
      expect(await isLocked(page)).toBe(true);
      await openRoom(page, address);
      return words(page);
    };
    await openRoom(page, first.address);
    await flip();
    const changed = await entries(page);
    expect(await again(first.address)).toContain("couldn't read or save");
    expect(await entries(page)).toEqual(changed);
    await flip();
    expect(await again(first.address)).toContain("You last opened it here");
    expect(await again(second.address)).toContain(nothing);
  });
});

test("a time that's still to come isn't called the last one", async () => {
  await open(async (page) => {
    await openRoom(page, first.address);
    await press(page, "Lock");
    expect(await isLocked(page)).toBe(true);
    await page.clock.setSystemTime(new Date("2026-03-04T09:12:10Z"));
    await openRoom(page, first.address);
    const read = await words(page);
    expect(read).not.toContain("last opened");
    expect(read).not.toContain("2027");
    expect(read).not.toContain(nothing);
    await press(page, "Lock");
    expect(await isLocked(page)).toBe(true);
    await openRoom(page, first.address);
    expect(await words(page)).toContain(
      "You last opened it here on 4 March 2026 at 14:42.",
    );
  });
});

test("a browser that blocks site data keeps the room shut and says why", async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), "blocked-"));
  await mkdir(join(folder.path, "Default"));
  await writeFile(
    join(folder.path, "Default/Preferences"),
    JSON.stringify({
      profile: { default_content_setting_values: { cookies: 2 } },
    }),
  );
  const context = await chromium.launchPersistentContext(folder.path, {
    channel: "chromium",
    reducedMotion: "reduce",
  });
  await withClock(context, start);
  const page = await visit(context);
  await connect(page, first.address);
  for (let i = 0; i < 2; i++) {
    await askToSign(page);
    await answer(page);
    await says(
      page,
      "This browser doesn't let Obscura save anything, so your room can't open. Allow site data for this page, then load it again.",
    );
    await title(page, "Phantom is connected");
    expect(await button(page, "Lock").count()).toBe(0);
  }
  await context.close();
});

test("while the curtains open, Lock waits for its words, and then it locks the room", async () => {
  const context = await browser.newContext();
  const page = await visit(context);
  const go = async (name: string) => {
    await button(page, name).waitFor();
    await page.waitForTimeout(600);
    await button(page, name).click();
  };
  await go("Phantom");
  await title(page, "Look for Phantom");
  await page.evaluate((one) => window.fakes[0]?.answer(one), first.address);
  await title(page, "Phantom is connected");
  await go("Open my room");
  await title(page, "Look for Phantom");
  await answer(page);
  await title(page, "Your room is open");
  const moves = async () =>
    page.evaluate(() => document.getAnimations().length);
  expect(await moves()).toBeGreaterThan(5);
  await button(page, "Lock").click();
  expect(await button(page, "Lock").count()).toBe(1);
  await page.waitForTimeout(2000);
  await button(page, "Lock").click();
  await title(page, "Which wallet is yours?");
  expect(await page.content()).not.toContain(first.address.slice(0, 4));
  await context.close();
});

test.each([
  "the Lock button",
  "a switched account",
  "a switched account the wallet doesn't mention",
  "a disconnect",
  "a wallet that's removed",
  "a freeze",
  "leaving the page",
])("%s locks the room, and nothing of it stays in the page", async (how) => {
  await open(async (page, context) => {
    await openRoom(page, first.address);
    await press(page, "Lock");
    expect(await isLocked(page)).toBe(true);
    await openRoom(page, first.address);
    const session = await context.newCDPSession(page);
    const holds = async (text: string) => {
      let heap = "";
      const add = ({ chunk }: { chunk: string }) => {
        heap += chunk;
      };
      session.on("HeapProfiler.addHeapSnapshotChunk", add);
      await session.send("HeapProfiler.takeHeapSnapshot", {});
      session.off("HeapProfiler.addHeapSnapshotChunk", add);
      return heap.includes(text);
    };
    const seen = "4 March 2027 at 14:42";
    expect(await holds(seen)).toBe(true);
    await page.evaluate(() => {
      window.looked = false;
    });
    if (how === "the Lock button") await press(page, "Lock");
    else
      await page.evaluate(
        ([what, one]) => {
          const [wallet] = window.fakes;
          if (what === "a switched account") wallet?.switchTo(one);
          if (what.endsWith("mention")) wallet?.switchTo(one, true);
          if (what === "a disconnect") wallet?.switchTo(null);
          if (what === "a wallet that's removed") wallet?.leave();
          if (what === "a freeze") document.dispatchEvent(new Event("freeze"));
          if (what === "leaving the page")
            dispatchEvent(new PageTransitionEvent("pagehide"));
        },
        [how, second.address] as const,
      );
    expect(await isLocked(page)).toBe(true);
    expect(await page.evaluate(() => window.looked)).toBe(true);
    expect(await holds(seen)).toBe(false);
    expect(await holders(page)).toBe(0);
    expect(await page.content()).not.toContain(first.address.slice(0, 4));
  });
});

test("a minute before 15 quiet ones it asks, and only Stay counts from then on", async () => {
  await open(async (page) => {
    const asks = "Still here? Your room locks within a minute.";
    await openRoom(page, first.address);
    await page.clock.fastForward(14 * minute - 5000);
    expect(await page.getByRole("status").innerText()).toBe("");
    const focused = async () =>
      page.evaluate(() => document.activeElement?.textContent);
    const heading = page.getByRole("heading", { level: 1 });
    await heading.evaluate((node) => {
      node.setAttribute("data-same", "yes");
    });
    await page.clock.fastForward(6000);
    await says(page, asks);
    expect(await heading.getAttribute("data-same")).toBe("yes");
    await page.mouse.move(300, 300);
    await page.mouse.move(400, 320);
    await page.mouse.wheel(0, 50);
    await page.keyboard.press("a");
    await page.clock.fastForward(2000);
    await says(page, asks);
    await button(page, "Stay").focus();
    await page.keyboard.press("Enter");
    await button(page, "Stay").waitFor({ state: "detached" });
    expect(await page.getByRole("status").innerText()).toBe("");
    expect(await focused()).toBe("Your room is open");
    await page.clock.fastForward(14 * minute + 1000);
    await says(page, asks);
    await page.clock.fastForward(minute);
    expect(await isLocked(page)).toBe(true);
  });
});

test.concurrent.each([
  "a key",
  "a click",
  "the wheel",
  "the mouse",
  "a script",
  "nothing",
])("%s in between decides whether the room stays open", async (what) => {
  await open(async (page) => {
    await openRoom(page, first.address);
    await page.mouse.move(400, 400);
    await page.clock.fastForward(10 * minute);
    if (what === "a key") await page.keyboard.press("a");
    if (what === "a click") await page.mouse.down();
    if (what === "the wheel") {
      await page.evaluate(() => {
        addEventListener("wheel", () => {
          window.turned = true;
        });
      });
      await page.mouse.wheel(0, 50);
      await page.waitForFunction(() => window.turned);
    }
    if (what === "a script")
      await page.evaluate(() => {
        for (const kind of ["keydown", "pointerdown", "pointermove", "wheel"])
          dispatchEvent(new Event(kind));
      });
    if (what === "the mouse") await page.mouse.move(300, 300);
    await page.clock.fastForward(10 * minute);
    const stays = what !== "nothing" && what !== "a script";
    await title(page, stays ? "Your room is open" : "Which wallet is yours?");
    await page.clock.fastForward(2000);
    expect(await button(page, "Lock").count()).toBe(stays ? 1 : 0);
  });
});

test.each(["a mouse movement", "Stay", "focus", "visibilitychange"])(
  "a computer that slept is locked before %s counts",
  async (what) => {
    await open(async (page) => {
      await openRoom(page, first.address);
      if (what === "Stay") {
        await page.clock.fastForward(14 * minute + 1000);
        await button(page, "Stay").waitFor();
        await page.clock.fastForward(600);
      }
      const now = await page.evaluate(() => Date.now());
      await page.clock.pauseAt(now + 1000);
      await page.clock.setSystemTime(now + 480 * minute);
      await title(page, "Your room is open");
      if (what === "a mouse movement") await page.mouse.move(300, 300);
      else if (what === "Stay") await button(page, "Stay").click();
      else
        await page.evaluate((name) => {
          (name === "focus" ? window : document).dispatchEvent(new Event(name));
        }, what);
      expect(await isLocked(page)).toBe(true);
    });
  },
);

test("setting the clock back buys no time", async () => {
  await open(async (page) => {
    await openRoom(page, first.address);
    await page.clock.fastForward(12 * minute);
    const back = async (minutes: number) => {
      const now = await page.evaluate(() => Date.now());
      await page.clock.setSystemTime(now - minutes * minute);
    };
    await back(11);
    await page.clock.fastForward(2 * minute + 2000);
    await says(page, "Still here? Your room locks within a minute.");
    await back(300);
    await page.clock.fastForward(2000);
    await says(page, "Still here? Your room locks within a minute.");
    await page.clock.fastForward(minute);
    expect(await isLocked(page)).toBe(true);
  });
});

test("opening it in another tab locks this one first", async () => {
  await open(async (page, context) => {
    await openRoom(page, first.address);
    const other = await visit(context);
    for (const tab of [page, other])
      await tab.evaluate(() => {
        new MutationObserver(() => {
          const what = document.querySelector("h1")?.textContent ?? "";
          localStorage[what] ??= performance.timeOrigin + performance.now();
        }).observe(document.body, { childList: true, subtree: true });
      });
    await openRoom(other, first.address);
    expect(await isLocked(page)).toBe(true);
    const at = async (what: string) =>
      other.evaluate((name) => Number(localStorage[name]), what);
    expect(await at("Your room is locked")).toBeLessThanOrEqual(
      await at("Your room is open"),
    );
    expect(await words(other)).toContain(
      "You last opened it here on 4 March 2027",
    );
    expect(await holders(other)).toBe(1);
    await openRoom(page, first.address);
    expect(await isLocked(other)).toBe(true);
  });
});

test("a signature that comes after a cancel leaves the room in another tab open", async () => {
  await open(async (page, context) => {
    await openRoom(page, first.address);
    const other = await visit(context);
    await connect(other, first.address);
    await askToSign(other);
    await press(other, "Cancel");
    await title(other, "Phantom is connected");
    await answer(other);
    await other.waitForTimeout(300);
    await title(page, "Your room is open");
    expect(await holders(page)).toBe(1);
  });
});

test("a tab still opening its box lets another one go first", async () => {
  await open(async (page, context) => {
    await pausedWhileOpening(page);
    const other = await visit(context);
    await openRoom(other, first.address);
    expect(await words(other)).toContain(nothing);
    await goOn(page).catch(() => {});
    await title(page, "Which wallet is yours?");
    await page.waitForTimeout(300);
    await title(other, "Your room is open");
    expect(await entries(other)).toHaveLength(1);
  });
});

test("a tab that doesn't answer keeps the new one shut, until it's closed", async () => {
  await open(async (page, context) => {
    const other = await context.newPage();
    await other.goto(site.url);
    await other.evaluate(() => {
      void navigator.locks.request("room", async () => new Promise(() => {}));
    });
    await connect(page, first.address);
    await askToSign(page);
    await answer(page);
    await press(page, "Cancel");
    await askToSign(page);
    const asked = Date.now();
    await answer(page);
    await says(
      page,
      "Your room is open in another tab. Close that tab, then try again.",
    );
    expect(Date.now() - asked).toBeLessThan(6000);
    expect(await entries(page)).toEqual([]);
    expect((await signatures(page)).left).toBe(0);
    await other.close();
    await page.waitForTimeout(300);
    expect(await holders(page)).toBe(0);
    await askToSign(page);
    await answer(page);
    await title(page, "Your room is open");
  });
});

test("a frozen tab gives the room back, and doesn't have it when it goes on", async () => {
  await open(async (page, context) => {
    await openRoom(page, first.address);
    const other = await visit(context);
    const session = await context.newCDPSession(page);
    await session.send("Page.setWebLifecycleState", { state: "frozen" });
    await openRoom(other, first.address);
    await session
      .send("Page.setWebLifecycleState", { state: "active" })
      .catch(() => {});
    expect(await isLocked(page)).toBe(true);
    await title(other, "Your room is open");
  });
});

test("a crashed tab doesn't keep the room", async () => {
  await open(async (page, context) => {
    await openRoom(page, first.address);
    const other = await visit(context);
    expect(await holders(other)).toBe(1);
    const session = await context.newCDPSession(page);
    void session.send("Page.crash").catch(() => {});
    // A system that writes a crash report keeps the crashed tab for seconds.
    await expect.poll(async () => holders(other), { timeout: 20_000 }).toBe(0);
    await page.close();
    await openRoom(other, first.address);
    expect(await holders(other)).toBe(1);
  });
});

test("the browser keeps a page for the Back button, but never one with an open room", async () => {
  await open(async (page) => {
    const back = async () => {
      await page.evaluate(() => {
        addEventListener("pageshow", ({ persisted }) => {
          sessionStorage.setItem("kept", String(persisted));
        });
      });
      await page.goto("about:blank");
      await page.goBack({ waitUntil: "commit" });
      expect(await isLocked(page)).toBe(true);
      return page.evaluate(() => {
        const kept = sessionStorage.getItem("kept");
        sessionStorage.clear();
        return kept;
      });
    };
    await connect(page, first.address);
    expect(await back()).toBe("true");
    await openRoom(page, first.address);
    expect(await back()).toBeNull();
    expect(await holders(page)).toBe(0);
  });
});
