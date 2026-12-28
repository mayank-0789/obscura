import { mkdtempDisposable, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import axe, { type AxeResults } from "axe-core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  type Browser,
  type BrowserContextOptions,
  chromium,
  type Page,
  serve,
} from "./browser.ts";
import { readable } from "./readable.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let site: Awaited<ReturnType<typeof serve>>;
let browser: Browser;

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  [site, browser] = await Promise.all([serve(), chromium.launch()]);
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

const wide = { width: 1440, height: 900 };
const wallet = "9fQ2nXbK5tRzYw7mVd3LpGcH8sJeAu4WkT6vNq1M3kL8";

async function visit(
  use: (page: Page, requests: string[]) => Promise<void>,
  options: BrowserContextOptions = {},
  prepare?: (page: Page) => Promise<unknown>,
) {
  const context = await browser.newContext({ viewport: wide, ...options });
  const page = await context.newPage();
  const complaints: string[] = [];
  const requests: string[] = [];
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      complaints.push(message.text());
  });
  page.on("pageerror", (error) => complaints.push(error.message));
  page.on("request", (request) => requests.push(request.url()));
  await prepare?.(page);
  await page.clock.install();
  await page.goto(site.url, { waitUntil: "networkidle" });
  await use(page, requests);
  await context.close();
  expect(
    complaints.filter(
      (text) => prepare === undefined || !text.includes("net::ERR_FAILED"),
    ),
  ).toEqual([]);
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function press(page: Page, name: string) {
  await button(page, name).waitFor();
  await page.clock.fastForward(500);
  await button(page, name).click();
}
const amount = (page: Page) => page.getByLabel("Amount in dollars");
const title = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

const places = {
  street: async () => {},
  room: async (page: Page) => {
    await press(page, "Open Obscura");
    await button(page, "Hide").waitFor();
  },
  paying: async (page: Page) => {
    await places.room(page);
    await press(page, "Maya");
    await amount(page).fill("40");
    await button(page, "Send $40.00 privately").waitFor();
  },
  door: async (page: Page) => {
    await places.room(page);
    await press(page, "Withdraw");
    await amount(page).fill("100");
    await page.getByLabel("To which wallet?").fill(wallet);
    await button(page, "Withdraw $100.00").waitFor();
  },
  problems: async (page: Page) => {
    await places.room(page);
    await press(page, "Withdraw");
    await amount(page).fill("1,000");
    await page.getByLabel("To which wallet?").fill("9fQ2nXbK5tRzYw7m");
    await page.getByText("Paste it again.").waitFor();
  },
  strangers: async (page: Page) => {
    await places.room(page);
    await press(page, "See all");
    await page.getByText("Łukasz").first().waitFor();
  },
  waiting: async (page: Page) => {
    await places.paying(page);
    await press(page, "Send $40.00 privately");
    await page.getByText("Waiting for Solana to confirm.").waitFor();
  },
} satisfies Record<string, (page: Page) => Promise<void>>;
type Place = keyof typeof places;
const screens: Place[] = [
  "street",
  "room",
  "paying",
  "door",
  "problems",
  "strangers",
  "waiting",
];

test("every picture loads at the start and moving around asks the host for nothing", async () => {
  for (const viewport of [wide, { width: 360, height: 640 }]) {
    const lists: string[][] = [];
    for (const go of [places.strangers, places.waiting, places.door]) {
      await visit(
        async (page, requests) => {
          const start = [...requests];
          await go(page);
          await page.waitForLoadState("networkidle");
          expect(requests).toEqual(start);
          expect(start.every((url) => url.startsWith(site.url))).toBe(true);
          lists.push(start.toSorted());
        },
        { viewport },
      );
    }
    expect(new Set(lists.map(String)).size).toBe(1);
    const pictures = site.files.filter((file) => file.endsWith(".avif"));
    expect(pictures).toHaveLength(9);
    for (const file of pictures)
      expect(lists[0]).toContain(new URL(file, site.url).href);
  }
});

test.each(["Enter", "Space"])("holding %s presses once", async (key) => {
  await visit(async (page) => {
    await places.room(page);
    await page.clock.fastForward(500);
    await button(page, "Hide").focus();
    for (let i = 0; i < 20; i++) {
      await page.keyboard.down(key);
      await page.waitForTimeout(40);
    }
    await page.keyboard.up(key);
    expect(await button(page, "Show").count()).toBe(1);
    await page.clock.fastForward(500);
    await page.keyboard.press(key);
    expect(await button(page, "Hide").count()).toBe(1);
  });
});

test("a double click presses once, and a slower second click counts", async () => {
  await visit(async (page) => {
    await places.room(page);
    await page.clock.fastForward(500);
    const status = page.getByRole("status");
    await button(page, "Ask for money").dblclick();
    expect(await status.innerText()).toBe("That comes later. Asked: 1");
    await page.waitForTimeout(600);
    await button(page, "Ask for money").click();
    expect(await status.innerText()).toBe("That comes later. Asked: 2");
  });
});

test("a button that just appeared or changed its words ignores every press for half a second", async () => {
  await visit(async (page) => {
    await places.paying(page);
    await page.clock.fastForward(500);
    await page.clock.pauseAt(Date.now() + 3_600_000);
    await amount(page).fill("41");
    const send = button(page, "Send $41.00 privately");
    const assist = () =>
      send.evaluate((node: HTMLElement) => {
        node.click();
      });
    await send.waitFor();
    for (const wait of [0, 499]) {
      await page.clock.runFor(wait);
      await assist();
      await send.dispatchEvent("click", { detail: 1 });
      await send.press("Enter");
      expect(await send.count()).toBe(1);
    }
    await page.clock.runFor(1);
    await assist();
    await page.getByText("Waiting for Solana to confirm.").waitFor();
  });
});

test("Enter in a box presses nothing and adds no line, and boxes keep browsers from saving or sending what is typed", async () => {
  await visit(async (page) => {
    await places.door(page);
    await page.clock.fastForward(500);
    for (const box of await page.getByRole("textbox").all()) {
      const before = await box.inputValue();
      await box.press("Enter");
      expect(await box.inputValue()).toBe(before);
      expect(
        await box.evaluate((node: HTMLInputElement) => [
          node.autocomplete,
          node.spellcheck,
          node.getAttribute("autocorrect"),
          node.getAttribute("autocapitalize"),
          node.name,
          node.form,
        ]),
      ).toEqual(["off", false, "off", "off", "", null]);
    }
    expect(await title(page, "Withdraw").count()).toBe(1);
  });
});

test.each(["1,000", "1e3", "-5", "1.0000001", "12\n34", " 5", "$5", "５", "."])(
  "typed amount %j stays as it is, with a message and no payment",
  async (text) => {
    await visit(
      async (page) => {
        await places.room(page);
        await press(page, "Maya");
        await amount(page).focus();
        await page.evaluate(
          (words) => navigator.clipboard.writeText(words),
          text,
        );
        await page.keyboard.press("Control+V");
        expect(await amount(page).inputValue()).toBe(text.replace("\n", " "));
        const message = page
          .getByRole("alert")
          .filter({ hasText: "Type an amount like 1250.50" });
        expect(await message.count()).toBe(1);
        expect(await amount(page).getAttribute("aria-invalid")).toBe("true");
        const id = await message.getAttribute("id");
        expect(await amount(page).getAttribute("aria-describedby")).toBe(id);
        expect(await page.getByText("Leaves your balance").count()).toBe(0);
        expect(await page.getByRole("button", { name: /Send/ }).count()).toBe(
          0,
        );
      },
      { permissions: ["clipboard-read", "clipboard-write"] },
    );
  },
);

test.each([
  ["40", "$0.19", "$40.15", "$39.96", "Send $40.00 privately"],
  ["1.000", "$0.151", "$1.15", "$0.999", "Send $1.00 privately"],
  [
    "0.123457",
    "$0.150124",
    "$0.273457",
    "$0.123333",
    "Send $0.123457 privately",
  ],
])(
  "paying %s shows fees, what leaves, what arrives and the amount understood",
  async (typed, fees, leaves, arrives, words) => {
    await visit(async (page) => {
      await places.room(page);
      await press(page, "Maya");
      await amount(page).fill(typed);
      await button(page, words).waitFor();
      const terms = await page.getByRole("term").allInnerTexts();
      const values = await page.getByRole("definition").allInnerTexts();
      expect(terms).toEqual(["Fees", "Leaves your balance", "Maya gets"]);
      expect(values).toEqual([fees, leaves, arrives]);
    });
  },
);

test("hidden amounts are nowhere in the page, for eyes, screen readers or copying", async () => {
  await visit(
    async (page) => {
      const digits = /1,?248|320\.|\$25|125\./;
      const everything = async () => {
        await page.keyboard.press("Control+A");
        await page.keyboard.press("Control+C");
        return [
          await page.content(),
          await page.locator("body").ariaSnapshot(),
          await page.evaluate(() => navigator.clipboard.readText()),
        ];
      };
      await places.room(page);
      for (const text of await everything()) expect(text).toMatch(digits);
      await press(page, "Hide");
      for (const text of await everything()) expect(text).not.toMatch(digits);
      expect(await page.getByText("Amount hidden").count()).toBe(4);
      await press(page, "Maya");
      for (const text of await everything()) expect(text).not.toMatch(digits);
      await amount(page).fill("40");
      await button(page, "Send $40.00 privately").waitFor();
      expect(await page.getByRole("definition").allInnerTexts()).toEqual([
        "$0.19",
        "$40.15",
        "$39.96",
      ]);
    },
    { permissions: ["clipboard-read", "clipboard-write"] },
  );
});

test("strangers' words change nothing but themselves", async () => {
  await visit(async (page) => {
    await places.strangers(page);
    const lines = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("button") });
    const amounts = (await lines.allInnerTexts()).map((text) =>
      text.slice(text.search(/[+−]/u)),
    );
    expect(amounts.join(" ")).toContain("+$1.00 +$2.00 +$3.00 +$4.00");
    expect(await page.locator("#app").innerText()).not.toMatch(
      /[\u202A-\u202E\u2066-\u2069]/u,
    );
    expect(await page.locator("img[src=x], #app li b b").count()).toBe(0);
    const spill = await page.locator("bdi").evaluateAll(
      (nodes) =>
        nodes.filter((node) => {
          const box = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return (
            style.unicodeBidi !== "isolate" ||
            style.overflowX === "visible" ||
            style.overflowY === "visible" ||
            box.right > innerWidth
          );
        }).length,
    );
    expect(spill).toBe(0);
  });
});

const sizes = [
  [1440, 900],
  [1280, 585],
  [1024, 768],
  [965, 560],
  [1280, 1024],
  [1920, 950],
  [2560, 1300],
  [720, 450],
  [360, 640],
  [320, 640],
] as const;

test.concurrent.each(screens)(
  "every word on the %s screen is readable at every size, and nothing scrolls sideways",
  async (name) => {
    await visit(async (page) => {
      await places[name](page);
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        expect({ width, faint: await readable(page) }).toEqual({
          width,
          faint: [],
        });
        expect(await sideways(page)).toEqual([]);
      }
    });
  },
);

test.concurrent.each(screens)(
  "every word on the %s screen is readable without pictures",
  async (name) => {
    await visit(
      async (page) => {
        await places[name](page);
        expect(await readable(page)).toEqual([]);
        await page.setViewportSize({ width: 360, height: 640 });
        expect(await readable(page)).toEqual([]);
      },
      {},
      (page) => page.route("**/*.avif", (route) => route.abort()),
    );
  },
);

async function sideways(page: Page) {
  return page.evaluate(() => {
    const wrong: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) wrong.push("page");
    for (const node of document.querySelectorAll<HTMLElement>("#app *")) {
      if (!node.checkVisibility({ visibilityProperty: true })) continue;
      if (node.closest("[aria-hidden=true]") !== null) continue;
      const area = node.getBoundingClientRect();
      if (area.width > 2 && (area.right > innerWidth + 1 || area.left < -1))
        wrong.push(node.outerHTML.slice(0, 80));
      if (
        node.scrollWidth > node.clientWidth + 2 &&
        node.clientWidth > 2 &&
        getComputedStyle(node).overflowX !== "visible"
      )
        wrong.push(`cut off: ${node.outerHTML.slice(0, 80)}`);
    }
    return wrong;
  });
}

test.concurrent.each([
  ["street", 1440, 900],
  ["room", 1440, 900],
  ["paying", 1440, 900],
  ["door", 1440, 900],
  ["door", 1920, 950],
] as const)(
  "every text on the %s screen in a %i by %i window grows at every zoom step",
  async (name, width, height) => {
    await visit(async (page) => {
      await places[name](page);
      const zooms = [1, 1.1, 1.25, 1.5, 2, 3, 4];
      const steps: number[][] = [];
      for (const zoom of zooms) {
        await page.setViewportSize({
          width: Math.round(width / zoom),
          height: Math.round(height / zoom),
        });
        const found = await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              "h1, h2, dt, dd, label, input, textarea, button, p, p > span",
            ),
          ]
            .filter((node) => node.checkVisibility() && node.textContent !== "")
            .map((node) => {
              const font = node.computedStyleMap().get("font-size");
              return font instanceof CSSUnitValue ? font.value : 0;
            }),
        );
        steps.push(found.map((size) => size * zoom));
        expect(await sideways(page)).toEqual([]);
      }
      const first = steps[0] ?? [];
      expect(first.length).toBeGreaterThan(3);
      const growth = first.map((size, i) =>
        steps.map((step) => (step[i] ?? 0) / size),
      );
      expect(growth).toEqual(
        growth.map((one) => one.toSorted((a, b) => a - b)),
      );
      expect(growth.filter((one) => (one.at(-1) ?? 0) < 2)).toEqual([]);
      const reading = growth.filter((_, i) => (first[i] ?? 0) < 24);
      expect(reading.length).toBeGreaterThan(2);
      expect(reading.filter((one) => (one[4] ?? 0) < 1.99)).toEqual([]);
    });
  },
);

test("an amount of a billion with six decimals fits its column on the widest and narrowest page", async () => {
  await visit(async (page) => {
    await places.room(page);
    await press(page, "Maya");
    await amount(page).fill("1000000000.123456");
    for (const size of [wide, { width: 320, height: 640 }]) {
      await page.setViewportSize(size);
      expect(await sideways(page)).toEqual([]);
      const cut = await amount(page).evaluate(
        (box: HTMLInputElement) => box.scrollWidth - box.clientWidth,
      );
      expect(cut).toBeLessThanOrEqual(1);
      const unit = await page.getByText("USDC", { exact: true }).boundingBox();
      expect((unit?.x ?? 999) + (unit?.width ?? 0)).toBeLessThan(size.width);
    }
  });
});

test("a payment screen shows its button on a small laptop without scrolling", async () => {
  await visit(
    async (page) => {
      for (const [go, name] of [
        [places.paying, "Send $40.00 privately"],
        [places.door, "Withdraw $100.00"],
      ] as const) {
        await page.reload();
        await go(page);
        const box = await button(page, name).boundingBox();
        expect((box?.y ?? 999) + (box?.height ?? 0)).toBeLessThanOrEqual(585);
      }
    },
    { viewport: { width: 1280, height: 585 } },
  );
});

test.concurrent.each(screens)(
  "the %s screen passes axe, with its names and roles",
  async (name) => {
    await visit(async (page) => {
      await places[name](page);
      await page.evaluate(axe.source);
      const result = await page.evaluate<AxeResults>(
        "axe.run({ rules: { 'color-contrast': { enabled: false } } })",
      );
      expect(
        [...result.violations, ...result.incomplete].map((rule) => rule.id),
      ).toEqual([]);
      expect(await page.getByRole("heading", { level: 1 }).count()).toBe(1);
      expect(await page.getByRole("status").count()).toBe(1);
    });
  },
);

test.concurrent.each([
  "street",
  "room",
  "paying",
  "door",
  "strangers",
] as const)(
  "every part of the %s screen can be reached by keyboard and shows it",
  async (name) => {
    await visit(async (page) => {
      await places[name](page);
      for (const viewport of [wide, { width: 360, height: 640 }]) {
        await page.setViewportSize(viewport);
        await page.evaluate(() => {
          scrollTo(0, 0);
        });
        await page.mouse.click(3, 3);
        const parts = await page
          .locator(
            "#app button:visible, #app input:visible, #app textarea:visible",
          )
          .count();
        const seen = new Set<string>();
        for (let i = 0; i < parts; i++) {
          await page.keyboard.press("Tab");
          const mark = await page.evaluate(() => {
            const node = document.activeElement;
            if (!(node instanceof HTMLElement)) return null;
            const area = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            const box = node.matches("input, textarea");
            const line = [node, node.parentElement].some(
              (at) =>
                at !== null && getComputedStyle(at).borderBottomWidth === "3px",
            );
            return {
              id: `${node.tagName} ${node.innerText} ${area.x.toString()} ${area.y.toString()}`,
              shown: box
                ? line
                : style.outlineStyle === "solid" &&
                  style.outlineWidth === "3px",
              inside: area.top >= -1 && area.bottom <= innerHeight + 1,
            };
          });
          expect(mark).toMatchObject({ shown: true, inside: true });
          seen.add(mark?.id ?? "");
        }
        expect(seen.size).toBe(parts);
      }
    });
  },
);

test("the new title takes over when the pressed button is gone", async () => {
  await visit(async (page) => {
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
      "BODY",
    );
    await places.room(page);
    await press(page, "Nila");
    await title(page, "Pay Nila").waitFor();
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
      "H1",
    );
    expect(
      await title(page, "Pay Nila").evaluate(
        (node) => getComputedStyle(node).outlineStyle,
      ),
    ).toBe("none");
  });
});

test.concurrent.each(["room", "paying", "door", "strangers"] as const)(
  "with high contrast on, no words on the %s screen cover others and buttons have an edge",
  async (name) => {
    await visit(
      async (page) => {
        await places[name](page);
        const covered = await page.evaluate(() => {
          const areas: { text: string; area: DOMRect; node: Element }[] = [];
          const root = document.querySelector("#app");
          if (root === null) return ["no page"];
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          while (walker.nextNode() !== null) {
            const node = walker.currentNode.parentElement;
            if (
              node === null ||
              node.clientWidth === 1 ||
              !node.checkVisibility({ visibilityProperty: true })
            )
              continue;
            const range = document.createRange();
            range.selectNodeContents(walker.currentNode);
            for (const area of range.getClientRects())
              if (area.width > 2)
                areas.push({
                  text: walker.currentNode.textContent ?? "",
                  area,
                  node,
                });
          }
          return areas.flatMap((one, i) =>
            areas.slice(i + 1).flatMap((two) => {
              const across =
                Math.min(one.area.right, two.area.right) -
                Math.max(one.area.left, two.area.left);
              const down =
                Math.min(one.area.bottom, two.area.bottom) -
                Math.max(one.area.top, two.area.top);
              return across > 2 &&
                down > 4 &&
                one.node.parentElement !== two.node.parentElement
                ? [`${one.text} and ${two.text}`]
                : [];
            }),
          );
        });
        expect(covered).toEqual([]);
        const edges = await page
          .locator("#app main button:visible")
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const style = getComputedStyle(node);
              return (
                style.borderTopStyle === "solid" ||
                style.textDecorationLine === "underline"
              );
            }),
          );
        expect(edges.every(Boolean)).toBe(true);
      },
      { forcedColors: "active" },
    );
  },
);

const moving = (page: Page) =>
  page.evaluate(
    () =>
      document.getAnimations().filter((move) => move.playState === "running")
        .length,
  );

test("the waiting sign rests after five seconds and never moves with reduced motion", async () => {
  await visit(async (page) => {
    await places.waiting(page);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
    expect(await moving(page)).toBeGreaterThan(0);
    await page.waitForTimeout(5_000);
    expect(await page.getByText("Waiting for Solana to confirm.").count()).toBe(
      1,
    );
    expect(await moving(page)).toBe(0);
  });
  await visit(
    async (page) => {
      await places.waiting(page);
      expect(await moving(page)).toBe(0);
    },
    { reducedMotion: "reduce" },
  );
});

test("status changes land in a region that was there before", async () => {
  await visit(async (page) => {
    await places.paying(page);
    const region = page.getByRole("status");
    await region.evaluate((node) => {
      node.setAttribute("data-same", "yes");
    });
    await press(page, "Send $40.00 privately");
    await page.getByText("Maya has it").waitFor();
    expect(await region.getAttribute("data-same")).toBe("yes");
    expect(await region.innerText()).toBe("Maya has it");
  });
});

test("nothing typed is left in the browser's files or comes back", async () => {
  const words = ["zebrafinch", "quokkanote"];
  const typeAndSearch = async (safe: boolean) => {
    await using folder = await mkdtempDisposable(join(tmpdir(), "profile-"));
    const context = await chromium.launchPersistentContext(folder.path, {
      channel: "chromium",
      viewport: wide,
    });
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(site.url);
    await places.room(page);
    await press(page, "Someone new");
    if (!safe)
      await page.locator("textarea").evaluateAll((boxes) => {
        for (const box of boxes) box.removeAttribute("autocomplete");
      });
    await page.getByLabel("Their address").pressSequentially(words[0] ?? "");
    await page.getByLabel("Private note for").pressSequentially(words[1] ?? "");
    await page.goto("about:blank");
    await page.waitForTimeout(3_500);
    await context.close();
    const found: string[] = [];
    for (const file of await readdir(folder.path, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!file.isFile()) continue;
      const bytes = await readFile(join(file.parentPath, file.name));
      for (const word of words)
        if (
          bytes.includes(word) ||
          bytes.includes(Buffer.from(word, "utf16le"))
        )
          found.push(`${word} in ${file.name}`);
    }
    return found;
  };
  const [kept, unsafe] = await Promise.all([
    typeAndSearch(true),
    typeAndSearch(false),
  ]);
  expect(unsafe.length).toBeGreaterThan(0);
  expect(kept).toEqual([]);
});
