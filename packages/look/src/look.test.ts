import { mkdtempDisposable, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  atEverySize,
  byKeyboard,
  inHighContrast,
  named,
  sideways,
  whileZooming,
  wide,
  withoutPictures,
} from "@obscura/safe-page/checks";
import { serve } from "@obscura/safe-page/serve";
import {
  type Browser,
  type BrowserContextOptions,
  chromium,
  type Page,
} from "playwright-core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let site: Awaited<ReturnType<typeof serve>>;
let browser: Browser;

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  [site, browser] = await Promise.all([
    serve("packages/look/page"),
    chromium.launch(),
  ]);
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

const wallet = "9fQ2nXbK5tRzYw7mVd3LpGcH8sJeAu4WkT6vNq1M3kL8";

async function visit(
  use: (page: Page, requests: string[]) => Promise<void>,
  options: BrowserContextOptions = {},
  prepare?: (page: Page) => Promise<unknown>,
) {
  const context = await browser.newContext({
    viewport: wide,
    reducedMotion: "reduce",
    ...options,
  });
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
  await page.goto(site.url);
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
const freeze = async (page: Page) =>
  page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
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
    await freeze(page);
    await press(page, "Send $40.00 privately");
    await page.getByText("Waiting for Solana to confirm.").waitFor();
  },
  done: async (page: Page) => {
    await places.waiting(page);
    await page.clock.fastForward(3000);
    await button(page, "Once more").waitFor();
  },
  mistyped: async (page: Page) => {
    await places.room(page);
    await press(page, "Maya");
    await amount(page).fill("1,000");
    await page.getByText("Type an amount like 1250.50").waitFor();
  },
  long: async (page: Page) => {
    await places.room(page);
    await press(page, "Maya");
    await amount(page).fill("1000.123456");
    await button(page, "Send $1,000.123456 privately").waitFor();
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
  "done",
  "mistyped",
];

test("every picture loads at the start and moving around asks the host for nothing", async () => {
  for (const viewport of [wide, { width: 360, height: 640 }]) {
    const lists: string[][] = [];
    for (const go of [places.strangers, places.waiting, places.door]) {
      await visit(
        async (page, requests) => {
          await page.waitForLoadState("networkidle");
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
    expect(pictures).toHaveLength(12);
    for (const file of pictures)
      expect(lists[0]).toContain(new URL(file, site.url).href);
  }
});

test("the look is eight colours, seven sizes and one font", async () => {
  const css = await readFile("packages/look/src/look.css", "utf8");
  const [, set = "", rest = ""] = /:root \{([^}]*)\}([\s\S]*)/.exec(css) ?? [];
  expect(set.match(/#[\da-f]{3,8}/gi)).toHaveLength(8);
  expect(rest).not.toMatch(
    /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch|white(?!-)|black|red)\b/i,
  );
  expect(css.match(/@font-face/g)).toHaveLength(1);
  const names = "small|body|large|title|headline|hero|amount";
  expect(set.match(new RegExp(`--(?:${names}):`, "g"))).toHaveLength(7);
  const sizes = [...rest.matchAll(/font-size:\s*([^;]+);/g)].map(
    ([, value = ""]) => value,
  );
  expect(
    sizes.filter(
      (value) =>
        value !== "0.48em" &&
        !new RegExp(`var\\(--(?:${names})\\)`).test(value),
    ),
  ).toEqual([]);
});

test.each(["Enter", "Space"])("holding %s presses once", async (key) => {
  await visit(async (page) => {
    await places.room(page);
    await page.clock.fastForward(500);
    await button(page, "Hide").focus();
    for (let i = 0; i < 20; i++) {
      await page.keyboard.down(key);
      await page.clock.fastForward(40);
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
    await freeze(page);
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

test("a button that was there from the start waits half a second too", async () => {
  await visit(async (page) => {
    await freeze(page);
    await page.reload();
    await button(page, "Open Obscura").click();
    expect(await button(page, "Open Obscura").count()).toBe(1);
    await page.clock.runFor(500);
    await button(page, "Open Obscura").click();
    await button(page, "Hide").waitFor();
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

test("typed amounts that aren't amounts stay as they are, with a message and no payment", async () => {
  await visit(
    async (page) => {
      await places.room(page);
      await press(page, "Maya");
      const box = amount(page);
      const alerts = page.locator("[role=alert]");
      expect(await alerts.allInnerTexts()).toEqual(["", ""]);
      await alerts.first().evaluate((node) => {
        node.setAttribute("data-same", "yes");
      });
      const wrong = [
        "1,000",
        "1e3",
        "-5",
        "1.0000001",
        "12\n34",
        " 5",
        "$5",
        "５",
        ".",
      ];
      for (const text of wrong) {
        await box.fill("40");
        await button(page, "Send $40.00 privately").waitFor();
        await page.evaluate(
          (words) => navigator.clipboard.writeText(words),
          text,
        );
        await box.press("Control+A");
        await box.press("Control+V");
        const message = page
          .getByRole("alert")
          .filter({ hasText: "Type an amount like 1250.50" });
        await message.waitFor();
        expect(await box.inputValue()).toBe(text);
        expect(await box.getAttribute("aria-invalid")).toBe("true");
        expect(await message.getAttribute("data-same")).toBe("yes");
        expect(await box.getAttribute("aria-describedby")).toBe(
          await message.getAttribute("id"),
        );
        expect(await page.getByText("Leaves your balance").count()).toBe(0);
        expect(await page.getByRole("button", { name: /Send/ }).count()).toBe(
          0,
        );
      }
    },
    { permissions: ["clipboard-read", "clipboard-write"] },
  );
});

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

test("a withdrawal shows its three amounts, and warns before the button that everyone can see it", async () => {
  await visit(async (page) => {
    await places.door(page);
    const read = async (role: "term" | "definition") =>
      page.getByRole(role).allInnerTexts();
    expect(await read("term")).toEqual([
      "Fees",
      "Leaves your balance",
      "That wallet gets",
    ]);
    expect(await read("definition")).toEqual(["$0.45", "$100.15", "$99.70"]);
    const words = await page.locator("main").innerText();
    const order = [
      "That wallet gets",
      "Anyone can see this step on Solana: the wallet, and how much.",
      "Withdraw $100.00",
    ].map((part) => words.lastIndexOf(part));
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(order).not.toContain(-1);
  });
});

test("there's no payment without a full wallet address", async () => {
  await visit(async (page) => {
    await places.door(page);
    const box = page.getByLabel("To which wallet?");
    for (const text of ["", wallet.slice(0, 31), `${wallet}9`, `0${wallet}`]) {
      await box.fill(text);
      await button(page, "Withdraw $100.00").waitFor({ state: "detached" });
      expect(await page.getByRole("definition").count()).toBe(0);
      expect(
        await page.getByText("That isn't a full Solana address.").count(),
      ).toBe(text === "" ? 0 : 1);
      await box.fill(wallet);
      await button(page, "Withdraw $100.00").waitFor();
    }
  });
});

test.each([
  ["Maya", "1248.21", "That's more than you have"],
  ["Maya", "0.009999", "That amount is too small"],
  ["Withdraw", "1248.21", "That's more than you have"],
  ["Withdraw", "0.009999", "That amount is too small"],
])("%s with %s says why it can't be paid", async (where, typed, words) => {
  await visit(async (page) => {
    await places.room(page);
    await press(page, where);
    const box = amount(page);
    await box.fill(typed);
    const message = page.getByRole("alert").filter({ hasText: words });
    await message.waitFor();
    expect(await box.getAttribute("aria-invalid")).toBe("true");
    expect(await box.getAttribute("aria-describedby")).toBe(
      await message.getAttribute("id"),
    );
    expect(await page.getByRole("definition").count()).toBe(0);
  });
});

test("everyone has a lit window, and the last one is dark", async () => {
  await visit(async (page) => {
    await places.room(page);
    const people = page.locator("nav button");
    expect(await people.allInnerTexts()).toEqual([
      "Maya",
      "Dev",
      "Nila",
      "Omar",
      "Corner Café",
      "Someone new",
    ]);
    const pictures = await page
      .locator("nav i")
      .evaluateAll((nodes) =>
        nodes.map((node) => getComputedStyle(node).backgroundImage),
      );
    expect(pictures.map((url) => /\/(\w+)-[^/]+\.avif/.exec(url)?.[1])).toEqual(
      ["a", "b", "c", "b", "e", "off"],
    );
  });
});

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
      for (const spoken of [
        "Dev Website, part 2 plus $320.00",
        "Maya Sketches minus $25.00",
      ])
        expect(await button(page, spoken).count()).toBe(1);
      expect(await page.locator("main").ariaSnapshot()).toContain(
        "paragraph: $1,248.20 USDC",
      );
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
    expect(amounts.join(" ")).toContain(
      "−$1,000,000,000.123456 +$1.00 +$2.00 +$3.00 +$4.00",
    );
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

test("names from all over Europe are drawn in our own font", async () => {
  await visit(async (page) => {
    await places.strangers(page);
    const session = await page.context().newCDPSession(page);
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    const { root } = await session.send("DOM.getDocument");
    const { nodeIds } = await session.send("DOM.querySelectorAll", {
      nodeId: root.nodeId,
      selector: ".rows b bdi",
    });
    const fonts = await Promise.all(
      nodeIds.map((nodeId) =>
        session.send("CSS.getPlatformFontsForNode", { nodeId }),
      ),
    );
    const names = await page.locator(".rows b bdi").allInnerTexts();
    const lukasz = fonts[names.indexOf("Łukasz")]?.fonts;
    expect(lukasz?.map((font) => font.familyName)).toEqual(["Instrument Sans"]);
  });
});

test("a long name leaves the amount beside it whole, and letters keep their tails and marks", async () => {
  await visit(async (page) => {
    await places.strangers(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.clock.fastForward(500);
    await page.getByRole("button", { name: /onerror/ }).click();
    await amount(page).fill("40");
    await button(page, "Send $40.00 privately").waitFor();
    const lines = await page.getByRole("definition").evaluateAll((nodes) =>
      nodes.map((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return new Set([...range.getClientRects()].map(({ top }) => top)).size;
      }),
    );
    expect(lines).toEqual([1, 1, 1]);
    const above = await page.locator("h1 bdi").evaluate((node) => {
      const styles = node.computedStyleMap();
      const [font, padding] = ["font-size", "padding-top"].map((name) => {
        const value = styles.get(name);
        return value instanceof CSSUnitValue ? value.value : 0;
      });
      return (padding ?? 0) / (font ?? 1);
    });
    expect(above).toBeGreaterThan(0.29);
  });
});

test("the payment button waits again when its lines change, not when a note changes or the page renders again", async () => {
  await visit(async (page) => {
    await places.paying(page);
    await page.clock.fastForward(500);
    const send = button(page, "Send $40.00 privately");
    await page
      .getByRole("definition")
      .first()
      .evaluate((node) => {
        node.textContent = "$0.20";
      });
    await send.click();
    expect(await send.count()).toBe(1);
    await page.clock.fastForward(500);
    await page.getByLabel("Private note for").fill("Icons");
    await page.getByText("They may see it came from you").evaluate((node) => {
      if (node.firstChild !== null)
        node.firstChild.nodeValue = "9 seconds left";
    });
    await send.click();
    await page.getByText("Waiting for Solana to confirm.").waitFor();
  });
});

test.concurrent.each(screens)(
  "every word on the %s screen is readable at every size, and nothing scrolls sideways or lies over a window",
  async (name) => {
    await visit(async (page) => {
      await places[name](page);
      expect(await atEverySize(page)).toEqual([]);
    });
  },
);

test.concurrent.each(screens)(
  "every word on the %s screen is readable without pictures",
  async (name) => {
    await visit(
      async (page) => {
        await places[name](page);
        expect(await withoutPictures(page)).toEqual([]);
      },
      {},
      (page) => page.route("**/*.avif", (route) => route.abort()),
    );
  },
);

test.concurrent.each([
  ["street", 1440, 900],
  ["room", 1440, 900],
  ["paying", 1440, 900],
  ["door", 1440, 900],
  ["door", 1920, 950],
  ["long", 1280, 720],
  ["strangers", 1920, 1200],
] as const)(
  "every text on the %s screen in a %i by %i window grows at every zoom step",
  async (name, width, height) => {
    await visit(async (page) => {
      await places[name](page);
      expect(await whileZooming(page, width, height)).toEqual([]);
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
      const lines = await amount(page).evaluate((box) => {
        const font = box.computedStyleMap().get("font-size");
        return (
          box.clientHeight / (font instanceof CSSUnitValue ? font.value : 1)
        );
      });
      expect(lines).toBeLessThan(1.5);
      const unit = await page.getByText("USDC", { exact: true }).boundingBox();
      expect((unit?.x ?? 999) + (unit?.width ?? 0)).toBeLessThan(size.width);
    }
  });
});

test.each(["wide text spacing", "no font"])(
  "with %s every digit stays in view",
  async (what) => {
    await visit(
      async (page) => {
        for (const place of ["room", "long"] as const) {
          await page.reload();
          await places[place](page);
          if (what === "wide text spacing")
            await page.evaluate(() => {
              const sheet = new CSSStyleSheet();
              sheet.replaceSync(
                "* { letter-spacing: 0.12em !important; word-spacing: 0.16em !important; line-height: 1.5 !important; }",
              );
              document.adoptedStyleSheets = [sheet];
            });
          for (const size of [wide, { width: 320, height: 640 }]) {
            await page.setViewportSize(size);
            expect(await sideways(page, what !== "no font")).toEqual([]);
          }
        }
      },
      {},
      (page) =>
        page.route("**/*.woff2", (route) =>
          what === "no font" ? route.abort() : route.continue(),
        ),
    );
  },
);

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
      expect(await named(page)).toEqual([]);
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
      expect(await byKeyboard(page)).toEqual([]);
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

test.concurrent.each([
  "street",
  "room",
  "paying",
  "door",
  "strangers",
] as const)(
  "with high contrast on, no words on the %s screen cover others and buttons have an edge",
  async (name) => {
    await visit(
      async (page) => {
        await places[name](page);
        expect(await inHighContrast(page)).toEqual([]);
      },
      { forcedColors: "active" },
    );
  },
);

const lasts = (page: Page) =>
  page
    .locator("output")
    .evaluate((status) =>
      status
        .getAnimations({ subtree: true })
        .map((move) => move.effect?.getComputedTiming().endTime),
    );

test("the waiting sign moves for at most five seconds and never with reduced motion", async () => {
  await visit(async (page) => {
    await places.waiting(page);
    expect(await lasts(page)).toEqual([]);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const [ends, ...more] = await lasts(page);
    expect(ends).toBeGreaterThan(1000);
    expect(ends).toBeLessThanOrEqual(5000);
    expect(more).toEqual([]);
  });
});

test("a translated page still says when a payment has arrived", async () => {
  await visit(async (page) => {
    await places.waiting(page);
    await page.evaluate(() => {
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
    await page.clock.fastForward(3000);
    await page.getByText("Maya has it").waitFor();
    expect(await page.getByRole("status").innerText()).toBe("Maya has it");
    expect(await page.locator("output svg").count()).toBe(0);
  });
});

test.concurrent.each(["street", "room", "paying", "door"] as const)(
  "a translator that turns the page right to left moves nothing on the %s screen",
  async (place) => {
    await visit(async (page) => {
      await places[place](page);
      await page.evaluate(() => {
        document.documentElement.dir = "rtl";
      });
      expect(await atEverySize(page)).toEqual([]);
    });
  },
);

test("right-to-left words read right to left", async () => {
  await visit(async (page) => {
    const ends = async () =>
      page.locator("p.say").evaluate((node) => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        const text = walker.nextNode();
        if (text === null) throw new Error("no words");
        const [first, last] = [0, (text.nodeValue ?? "").length - 1].map(
          (at) => {
            const range = document.createRange();
            range.setStart(text, at);
            range.setEnd(text, at + 1);
            return range.getBoundingClientRect().left;
          },
        );
        return first !== undefined && last !== undefined && first < last;
      });
    const say = page.locator("p.say");
    await say.waitFor();
    for (const [words, leftToRight] of [
      ["Curtains closed.", true],
      ["الستائر مغلقة.", false],
    ] as const) {
      await say.evaluate((node, text) => {
        node.textContent = text;
      }, words);
      expect(await ends()).toBe(leftToRight);
    }
  });
});

test("a browser that turns every page dark leaves ours as it is", async () => {
  const pictures = await Promise.all(
    [[], ["--enable-features=WebContentsForceDark"]].map(async (args) => {
      const other = await chromium.launch({ channel: "chromium", args });
      const page = await other.newPage({ viewport: wide, colorScheme: "dark" });
      await page.goto(site.url);
      await page.getByRole("button", { name: "Open Obscura" }).waitFor();
      await page.waitForTimeout(600);
      await page.getByRole("button", { name: "Open Obscura" }).click();
      await page.getByRole("button", { name: "Hide" }).waitFor();
      await page.mouse.move(0, 0);
      await page.waitForLoadState("networkidle");
      const picture = await page.screenshot({ animations: "disabled" });
      await other.close();
      return picture;
    }),
  );
  const [plain, dark] = pictures;
  expect(plain !== undefined && dark?.equals(plain)).toBe(true);
});

test("status changes land in a region that was there before", async () => {
  await visit(async (page) => {
    await places.paying(page);
    const region = page.getByRole("status");
    await region.evaluate((node) => {
      node.setAttribute("data-same", "yes");
    });
    await press(page, "Send $40.00 privately");
    await page.getByText("Waiting for Solana to confirm.").waitFor();
    await page.clock.fastForward(3000);
    await page.getByText("Maya has it").waitFor();
    expect(await region.getAttribute("data-same")).toBe("yes");
    expect(await region.innerText()).toBe("Maya has it");
  });
});

test("nothing typed is left in the browser's files or comes back", async () => {
  const words = ["48151.62342", "zebrafinch", "quokkanote"] as const;
  const typeAndSearch = async (safe: boolean) => {
    await using folder = await mkdtempDisposable(join(tmpdir(), "profile-"));
    const context = await chromium.launchPersistentContext(folder.path, {
      channel: "chromium",
      viewport: wide,
      reducedMotion: "reduce",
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
    await amount(page).pressSequentially(words[0]);
    await page.getByLabel("Their address").pressSequentially(words[1]);
    await page.getByLabel("Private note for").pressSequentially(words[2]);
    await page.goto("about:blank");
    await page.waitForTimeout(3_500);
    await context.close();
    const found = new Set<string>();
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
          found.add(word);
    }
    return [...found].toSorted();
  };
  const [kept, unsafe] = await Promise.all([
    typeAndSearch(true),
    typeAndSearch(false),
  ]);
  expect(unsafe).toEqual(words.toSorted());
  expect(kept).toEqual([]);
});
