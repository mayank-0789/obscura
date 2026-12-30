import { hold, sideways, whileMoving } from "@obscura/safe-page/checks";
import { serve } from "@obscura/safe-page/serve";
import {
  type Browser,
  type BrowserContextOptions,
  chromium,
  type Page,
} from "playwright-core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

type Site = Awaited<ReturnType<typeof serve>>;
let site: Site;
/** Has a button for every place, list and piece of news. */
let every: Site;
let browser: Browser;

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  [site, every, browser] = await Promise.all([
    serve("packages/look/page"),
    serve("packages/look/page/moving"),
    chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] }),
  ]);
});
afterAll(async () => {
  await browser.close();
  await site.close();
  await every.close();
});

const still: BrowserContextOptions = { reducedMotion: "reduce" };

async function visit(
  use: (page: Page) => Promise<void>,
  options: BrowserContextOptions = {},
  { url } = site,
) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ...options,
  });
  const page = await context.newPage();
  const wrong: string[] = [];
  page.on("console", (message) => wrong.push(message.text()));
  page.on("pageerror", (error) => wrong.push(error.message));
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  await use(page);
  await context.close();
  expect(wrong).toEqual([]);
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

/** Presses at once, as the browser reports the first, second or third click of a quick series. */
async function click(page: Page, name: string, count = 1) {
  const box = await button(page, name).boundingBox();
  if (box === null) throw new Error(`no ${name}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: count });
  await page.mouse.up({ clickCount: count });
}
const asked = async (page: Page) =>
  Number(/\d*$/.exec(await page.getByRole("status").innerText())?.[0]);

test("a press that came too early doesn't block the next one of a quick series", async () => {
  await visit(async (page) => {
    await click(page, "Open Obscura");
    await click(page, "Ask for money");
    expect(await asked(page)).toBe(0);
    await page.waitForTimeout(550);
    await click(page, "Ask for money", 2);
    expect(await asked(page)).toBe(1);
  }, still);
});

test("fast clicking presses once, however long it goes on and whatever comes under the pointer", async () => {
  await visit(async (page) => {
    await click(page, "Open Obscura");
    for (const count of [2, 3, 4]) {
      await page.waitForTimeout(550);
      await click(page, "Ask for money", count);
    }
    expect(await asked(page)).toBe(0);
    await click(page, "Ask for money");
    expect(await asked(page)).toBe(1);
  }, still);
});

test("after a press that counted, no other counts for half a second, with mouse or keyboard", async () => {
  await visit(async (page) => {
    await click(page, "Open Obscura");
    await page.waitForTimeout(550);
    await click(page, "Ask for money");
    await click(page, "Ask for money");
    await click(page, "Add money");
    await page.keyboard.press("Enter");
    await button(page, "Withdraw").press("Space");
    expect(await asked(page)).toBe(1);
    await page.waitForTimeout(550);
    await button(page, "Add money").press("Enter");
    expect(await asked(page)).toBe(2);
    await click(page, "Ask for money");
    expect(await asked(page)).toBe(2);
    await page.waitForTimeout(550);
    await click(page, "Ask for money");
    expect(await asked(page)).toBe(3);
  }, still);
});

test("a press right after the tab comes back into view doesn't count, and a later one does", async () => {
  await visit(async (page) => {
    await click(page, "Open Obscura");
    await page.waitForTimeout(550);
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await click(page, "Ask for money");
    expect(await asked(page)).toBe(0);
    await page.waitForTimeout(550);
    await click(page, "Ask for money");
    expect(await asked(page)).toBe(1);
  }, still);
});

const style = async (page: Page, rules: string) =>
  page.evaluate((text) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    document.adoptedStyleSheets = [sheet];
  }, rules);

const streetToRoom = 1700;
const wide = { width: 1440, height: 900 };
const sizes = [
  wide,
  { width: 1920, height: 1080 },
  { width: 1280, height: 585 },
  { width: 720, height: 450 },
  { width: 390, height: 844 },
];
const journey = [
  "Open Obscura",
  "Withdraw",
  "Back",
  "Dev",
  "Back",
  "Someone new",
  "Back",
];

/** Presses in every frame until it counts. What's drawn just before and just after, and how long the words had been there. */
async function go(page: Page, name: string) {
  return page.evaluate(async (wanted) => {
    const find = () =>
      [...document.querySelectorAll<HTMLElement>("main button, nav button")]
        .filter((node) => node.closest("[inert]") === null)
        .find((node) => node.innerText.trim() === wanted);
    const opacity = (node: Element | null): number =>
      node === null
        ? 1
        : Number(getComputedStyle(node).opacity) * opacity(node.parentElement);
    const pictures = () =>
      [...document.querySelectorAll("#app *")].flatMap((node) => {
        const { backgroundImage, borderImageSource } = getComputedStyle(node);
        const file = /([a-z]+)-[^/]+\.avif/.exec(
          backgroundImage + borderImageSource,
        )?.[1];
        const seen =
          opacity(node) *
          Number(node.checkVisibility({ visibilityProperty: true }));
        const { x, y, width } = node.getBoundingClientRect();
        return file === undefined || seen < 0.05
          ? []
          : [{ file, seen, x, y, width }];
      });
    const was = document.querySelector("h1")?.textContent;
    const began = performance.now();
    let words = 0;
    for (;;) {
      const node = find();
      if (words === 0 && node !== undefined && opacity(node) > 0)
        words = performance.now();
      const before = pictures();
      node?.click();
      await Promise.resolve();
      if (document.querySelector("h1")?.textContent !== was) {
        const now = performance.now();
        return {
          before,
          after: pictures(),
          waited: now - words,
          all: now - began,
        };
      }
      if (performance.now() - began > 10_000) throw new Error(`no ${wanted}`);
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    }
  }, name);
}

const finish = async (page: Page) =>
  page.evaluate(() => {
    for (const move of document.getAnimations()) move.finish();
  });

const moves = async (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .map(({ effect }) =>
        effect instanceof KeyframeEffect
          ? (effect.target?.outerHTML.slice(0, 80) ?? "")
          : "",
      ),
  );

test.concurrent.each(sizes)(
  "words can be read at every moment of every move, and no scrollbar flashes up, on %o",
  async (viewport) => {
    await visit(
      async (page) => {
        const wrong: string[] = [];
        for (const [step, name] of journey.entries()) {
          await go(page, name);
          const last = step === 0 ? streetToRoom : 1150;
          const parts = [0, 0.3, 0.52, 0.6, 0.7, 0.78, 0.86, 0.94];
          const found = await whileMoving(
            page,
            parts.map((part) => Math.round(part * last)),
          );
          wrong.push(...found.map((what) => `${name}: ${what}`));
          await finish(page);
        }
        expect(wrong).toEqual([]);
      },
      { viewport },
    );
  },
);

test.each(sizes.slice(0, 3))(
  "the window's frame is solid on both sides while the curtains open, on %o",
  async (viewport) => {
    await visit(
      async (page) => {
        await style(page, "[data-window] { visibility: hidden !important }");
        await go(page, "Open Obscura");
        const thin: string[] = [];
        for (let moment = 0; moment <= streetToRoom; moment += 25) {
          await hold(page, moment);
          const strip = await page.screenshot({
            clip: {
              x: 0,
              y: viewport.height * 0.62,
              width: viewport.width - 20,
              height: 1,
            },
          });
          const dark = await page.evaluate(async (png) => {
            const bytes = Uint8Array.from(atob(png), (letter) =>
              letter.charCodeAt(0),
            );
            const image = await createImageBitmap(new Blob([bytes]));
            const pen = new OffscreenCanvas(image.width, 1).getContext("2d");
            if (pen === null) throw new Error("no canvas");
            pen.drawImage(image, 0, 0);
            const { data } = pen.getImageData(0, 0, image.width, 1);
            const light = Array.from({ length: image.width }, (_, i) =>
              Math.max(...data.slice(i * 4, i * 4 + 3)),
            );
            const lit = light.flatMap((one, i) => (one > 110 ? [i] : []));
            const [first = 0, last = 0] = [lit.at(0), lit.at(-1)];
            const [left = 0, right = 0] = [
              light.slice(Math.max(0, first - 60), first),
              light.slice(last, last + 60),
            ].map((part) => {
              let [now, most] = [0, 0];
              for (const one of part) {
                now = one < 34 ? now + 1 : 0;
                most = Math.max(most, now);
              }
              return most;
            });
            return { left: first < 60 ? 99 : left, right };
          }, strip.toString("base64"));
          if (dark.left < 3 || dark.right < 3)
            thin.push(`${moment.toString()} ms: ${JSON.stringify(dark)}`);
        }
        expect(thin).toEqual([]);
      },
      { viewport },
    );
  },
);

test.concurrent.each([wide, { width: 390, height: 844 }])(
  "five seconds after a press nothing moves, nothing is drawn, and nothing of the move is left, on %o",
  async (viewport) => {
    const ends: string[][] = [];
    for (const reducedMotion of ["no-preference", "reduce"] as const)
      await visit(
        async (page) => {
          const session = await page.context().newCDPSession(page);
          await session.send("Performance.enable");
          const work = async () =>
            (await session.send("Performance.getMetrics")).metrics.filter(
              ({ name }) => ["LayoutCount", "RecalcStyleCount"].includes(name),
            );
          const pages: string[] = [];
          for (const name of journey.slice(0, 5)) {
            await go(page, name);
            await page.waitForTimeout(5000);
            const before = await work();
            await page.waitForTimeout(400);
            expect([name, await work()]).toEqual([name, before]);
            expect([name, ...(await moves(page))]).toEqual([name]);
            pages.push(
              await page
                .locator("#app")
                .evaluate((node) => node.outerHTML.replaceAll(' style=""', "")),
            );
          }
          ends.push(pages);
        },
        { viewport, reducedMotion },
      );
    expect(ends[0]).toEqual(ends[1]);
  },
);

test.each([{ reducedMotion: "reduce" }, { forcedColors: "active" }] as const)(
  "with %o nothing moves at all",
  async (option) => {
    await visit(async (page) => {
      for (const name of journey.slice(0, 4)) {
        await go(page, name);
        expect([name, ...(await moves(page))]).toEqual([name]);
      }
      await page.getByLabel("Amount in dollars").fill("40");
      await page.waitForTimeout(550);
      const send = button(page, "Send $40.00 privately");
      await send.hover();
      await page.mouse.down();
      expect(await moves(page)).toEqual([]);
      await page.mouse.up();
      await page.getByText("Waiting for Solana").waitFor();
      expect(await moves(page)).toEqual([]);
    }, option);
  },
);

test("switching movement off in the middle of a move ends it at once", async () => {
  await visit(async (page) => {
    await go(page, "Open Obscura");
    await page.waitForTimeout(300);
    expect(await moves(page)).not.toEqual([]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForTimeout(100);
    expect(await moves(page)).toEqual([]);
    const { waited } = await go(page, "Withdraw");
    expect(waited).toBeGreaterThanOrEqual(350);
    expect(waited).toBeLessThan(900);
  });
});

test.each([wide, { width: 390, height: 844 }])(
  "a press counts half a second after its words start to appear, on %o",
  async (viewport) => {
    await visit(
      async (page) => {
        await go(page, "Open Obscura");
        for (const name of journey.slice(1)) {
          const { waited, all } = await go(page, name);
          expect([name, waited >= 480, waited < 900, all < 2600]).toEqual([
            name,
            true,
            true,
            true,
          ]);
        }
      },
      { viewport },
    );
  },
);

test("a click made while the words are still fading in doesn't count, even if it's handed over late", async () => {
  await visit(async (page) => {
    await go(page, "Open Obscura");
    const box = await button(page, "Ask for money").boundingBox();
    if (box === null) throw new Error("no button");
    const session = await page.context().newCDPSession(page);
    const at = {
      x: box.x + 9,
      y: box.y + 9,
      button: "left",
      clickCount: 1,
    } as const;
    await page.evaluate(
      async () =>
        new Promise<void>((resolve) => {
          const freeze = () => {
            resolve();
            setTimeout(() => {
              const end = performance.now() + 900;
              while (performance.now() < end);
            }, 20);
          };
          document.addEventListener(
            "animationstart",
            () => setTimeout(freeze, 60),
            { once: true },
          );
        }),
    );
    await Promise.all([
      session.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at }),
      session.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        ...at,
      }),
    ]);
    await page.waitForTimeout(100);
    expect(await asked(page)).toBe(0);
    await page.waitForTimeout(600);
    await click(page, "Ask for money");
    expect(await asked(page)).toBe(1);
  });
});

test.concurrent.each([wide, { width: 390, height: 844 }])(
  "turning round goes on from where everything is, on %o",
  async (viewport) => {
    const turns = [
      ["Open Obscura", "Withdraw", "Back", "Withdraw", "Back", "Dev", "Back"],
      [
        "Open Obscura",
        "Dev",
        "Back",
        "Withdraw",
        "Back",
        "Nila",
        "Back",
        "Omar",
      ],
      ["Open Obscura", "Someone new", "Back", "Someone new", "Back", "Maya"],
    ];
    for (const turn of turns)
      await visit(
        async (page) => {
          await style(page, "html { scrollbar-gutter: stable }");
          for (const name of turn) {
            const { before, after } = await go(page, name);
            const near = (a: (typeof before)[0], b: (typeof before)[0]) =>
              a.file === b.file &&
              Math.abs(a.x - b.x) < 4 &&
              Math.abs(a.y - b.y) < 4 &&
              Math.abs(a.width - b.width) < 4 &&
              Math.abs(a.seen - b.seen) < 0.08;
            const lost = before.filter((a) => !after.some((b) => near(a, b)));
            const sudden = after.filter((b) => !before.some((a) => near(a, b)));
            const cut = viewport.width < 960;
            const people = ["a", "b", "c", "e", "off"];
            const jumps = [...lost, ...sudden].filter(
              ({ file }) => !cut || !people.includes(file),
            );
            expect([turn, name, ...jumps]).toEqual([turn, name]);
          }
        },
        { viewport },
      );
  },
);

test("names and amounts are gone from the page as soon as you leave", async () => {
  await visit(async (page) => {
    const all = async () => page.evaluate(() => document.body.outerHTML);
    await go(page, "Open Obscura");
    expect(await all()).toMatch(/Maya[^]*Corner Café/);
    await go(page, "Withdraw");
    expect(await all()).not.toMatch(/Maya|Dev|Nila|Omar|Corner|320|125\.00/);
    await go(page, "Back");
    await go(page, "Dev");
    expect(await all()).not.toMatch(/Maya|Nila|Omar|Corner|320|125\.00/);
  });
});

test("only another place starts a move: no list, no name, no news, no zoom", async () => {
  await visit(
    async (page) => {
      await go(page, "To room");
      await page.waitForTimeout(5100);
      const outside = async () =>
        page.screenshot({
          clip: { x: 900, y: 0, width: 540, height: 900 },
          animations: "allow",
        });
      const quiet = async (name: string) => {
        await page.waitForTimeout(550);
        await click(page, name);
        expect([name, ...(await moves(page))]).toEqual([name]);
      };
      const before = await outside();
      await quiet("Land");
      expect((await outside()).equals(before)).toBe(true);
      for (const name of ["No list", "Few", "Nobody", "Long", "Many"]) {
        await quiet(name);
      }
      expect(await button(page, "Maya").isVisible()).toBe(true);
      for (const zoom of [2, 1, 1.25, 4, 1]) {
        await page.setViewportSize({
          width: Math.round(1440 / zoom),
          height: Math.round(900 / zoom),
        });
        expect([zoom, ...(await moves(page))]).toEqual([zoom]);
      }
      await go(page, "Pay Dev");
      await page.waitForTimeout(5100);
      const paying = await outside();
      await quiet("Land");
      expect((await outside()).equals(paying)).toBe(true);
    },
    {},
    every,
  );
});

test("everything that isn't one of the five moves is a straight cut", async () => {
  await visit(
    async (page) => {
      for (const path of [
        ["To room", "To street"],
        ["To door", "To street"],
        ["Pay Dev", "To street"],
        ["To room", "Pay Dev", "To door"],
        ["Pay new", "To door", "To street"],
      ])
        for (const [step, name] of path.entries()) {
          await go(page, name);
          if (step === 0 && name === "To room") continue;
          if (step === 1 && name === "Pay Dev") continue;
          const left = await moves(page);
          const gliding = left.filter((node) => !node.startsWith("<i"));
          expect([path, name, ...gliding]).toEqual([path, name]);
        }
    },
    {},
    every,
  );
});

test.concurrent.each(["Few", "Long", "Nobody"])(
  "with the list %s, resizing in the middle of a move ends in the right place",
  async (list) => {
    await visit(
      async (page) => {
        await page.waitForTimeout(100);
        await click(page, list);
        for (const name of [
          "To room",
          "To door",
          "To room",
          "Pay new",
          "To room",
        ]) {
          await page.setViewportSize(wide);
          await go(page, name);
          await page.waitForTimeout(350);
          await page.setViewportSize({ width: 1100, height: 760 });
          await page.waitForTimeout(100);
          await finish(page);
          await page.waitForTimeout(100);
          const there = await page.screenshot();
          expect([name, ...(await sideways(page))]).toEqual([name]);
          await page.setViewportSize(wide);
          await page.setViewportSize({ width: 1100, height: 760 });
          const same = (await page.screenshot()).equals(there);
          expect([name, same]).toEqual([name, true]);
        }
      },
      {},
      every,
    );
  },
);
