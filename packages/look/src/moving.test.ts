import { allLoaded, hold, whileMoving } from "@obscura/safe-page/checks";
import { serve } from "@obscura/safe-page/serve";
import {
  type Browser,
  type BrowserContextOptions,
  chromium,
  type Page,
} from "playwright-core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

type Site = Awaited<ReturnType<typeof serve>>;
let site: Site;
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
  await page.goto(url);
  await allLoaded(page);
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
          at: now,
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

/** Stops the page just before the glide ends, with the curtain hanging still already. */
async function justBeforeTheEnd(page: Page) {
  const ends = await page.evaluate(() => {
    const times = document.getAnimations().map((move) => {
      const { effect } = move;
      const node = effect instanceof KeyframeEffect ? effect.target : null;
      if (node?.parentElement?.className !== "half")
        return Number(effect?.getComputedTiming().endTime);
      move.finish();
      return 0;
    });
    return Math.max(1, ...times);
  });
  await hold(page, ends - 1);
}

/** The page once two pictures in a row are the same. A slow machine draws a stopped move late. */
async function drawn(page: Page) {
  let last = await page.screenshot();
  for (let more = 0; more < 20; more++) {
    await page.waitForTimeout(200);
    const next = await page.screenshot();
    if (next.equals(last)) return next;
    last = next;
  }
  throw new Error("the stopped move keeps changing");
}

/** How many points of the page differ clearly from this picture, one in sixteen looked at. */
async function differs(page: Page, picture: Buffer, now?: Buffer) {
  const shots = [picture, now ?? (await page.screenshot())];
  return page.evaluate(
    async (pictures) => {
      const [first = [], second = []] = await Promise.all(
        pictures.map(async (png) => {
          const bytes = Uint8Array.from(atob(png), (letter) =>
            letter.charCodeAt(0),
          );
          const image = await createImageBitmap(new Blob([bytes]));
          const [width, height] = [image.width / 4, image.height / 4];
          const pen = new OffscreenCanvas(width, height).getContext("2d");
          pen?.drawImage(image, 0, 0, width, height);
          return Array.from(pen?.getImageData(0, 0, width, height).data ?? []);
        }),
      );
      return first.filter(
        (value, at) => Math.abs(value - (second[at] ?? 0)) > 30,
      ).length;
    },
    shots.map((shot) => shot.toString("base64")),
  );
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
          const paying = await page.locator(".paying, .from-paying").count();
          const last = step === 0 ? streetToRoom : paying > 0 ? 900 : 1150;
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

/** How wide the dark frame is on both sides of what's lit, in a strip one point thin. 99 if that side is outside the page. */
async function frame(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
) {
  const strip = await page.screenshot({ clip });
  return page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes]));
    const pen = new OffscreenCanvas(image.width, image.height).getContext("2d");
    if (pen === null) throw new Error("no canvas");
    pen.drawImage(image, 0, 0);
    const { data } = pen.getImageData(0, 0, image.width, image.height);
    const light = Array.from({ length: data.length / 4 }, (_, i) =>
      Math.max(...data.slice(i * 4, i * 4 + 3)),
    );
    const lit = light.flatMap((one, i) => (one > 110 ? [i] : []));
    const [first = 0, last = 0] = [lit.at(0), lit.at(-1)];
    return [
      { part: light.slice(Math.max(0, first - 60), first), inside: first > 60 },
      { part: light.slice(last, last + 60), inside: last < light.length - 60 },
    ].map(({ part, inside }) => {
      let [now, most] = [0, 0];
      for (const one of part) {
        now = one < 34 ? now + 1 : 0;
        most = Math.max(most, now);
      }
      return inside ? most : 99;
    });
  }, strip.toString("base64"));
}

test.concurrent.each(sizes.slice(0, 3))(
  "the window's frame is solid on every side while the curtains open, on %o",
  async (viewport) => {
    await visit(
      async (page) => {
        await style(page, "[data-window] { visibility: hidden !important }");
        await go(page, "Open Obscura");
        const { width, height } = viewport;
        const thin: string[] = [];
        for (let moment = 0; moment <= streetToRoom; moment += 50) {
          await hold(page, moment);
          const box = await page.locator(".mine").boundingBox();
          if (box === null) throw new Error("no window");
          const x =
            Math.max(0, box.x) +
            0.41 * (Math.min(width, box.x + box.width) - Math.max(0, box.x));
          const sides = [
            ...(await frame(page, {
              x: 0,
              y: height * 0.62,
              width: width - 20,
              height: 1,
            })),
            ...(await frame(page, { x, y: 0, width: 1, height })),
          ];
          // The lower edge is thinner than the others while the window is small.
          if (sides.some((side, i) => side < (i === 3 ? 1 : 3)))
            thin.push(`${moment.toString()} ms: ${sides.join()}`);
        }
        expect(thin).toEqual([]);
      },
      { viewport },
    );
  },
);

test.concurrent.each([wide, { width: 390, height: 844 }])(
  "every move ends within five seconds of the press, and then nothing is drawn and nothing of it is left, on %o",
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
            const { at } = await go(page, name);
            await page.waitForTimeout(300);
            // By the browser's own clock, however slowly this machine draws.
            const last = await page.evaluate(() =>
              Math.max(
                0,
                ...document
                  .getAnimations()
                  .map(
                    ({ startTime, effect }) =>
                      Number(startTime) +
                      Number(effect?.getComputedTiming().endTime),
                  ),
              ),
            );
            expect([name, last - at < 5000]).toEqual([name, true]);
            await page.waitForFunction(
              () => document.getAnimations().length === 0,
            );
            await page.waitForTimeout(400);
            const before = await work();
            await page.waitForTimeout(400);
            expect([name, await work()]).toEqual([name, before]);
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

test.each([500, 1000, 1400])(
  "a click made %i ms into the opening doesn't count, however busy the page is",
  async (moment) => {
    await visit(async (page) => {
      const session = await page.context().newCDPSession(page);
      const box = await button(page, "Open Obscura").boundingBox();
      await go(page, "Open Obscura");
      const ask = await button(page, "Ask for money").boundingBox();
      if (box === null || ask === null) throw new Error("no button");
      await page.waitForTimeout(moment - 100);
      const busy = page.evaluate(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
        const end = performance.now() + 2000;
        while (performance.now() < end);
      });
      await page.waitForTimeout(60);
      const at = {
        x: ask.x + 9,
        y: ask.y + 9,
        button: "left",
        clickCount: 1,
      } as const;
      const send = async (type: "mousePressed" | "mouseReleased") =>
        session.send("Input.dispatchMouseEvent", { type, ...at });
      await Promise.all([busy, send("mousePressed"), send("mouseReleased")]);
      await page.waitForTimeout(200);
      expect(await asked(page)).toBe(0);
      await click(page, "Ask for money");
      expect(await asked(page)).toBe(1);
    });
  },
);

test("a mouse button or key that goes down too early doesn't count when it's let go later", async () => {
  await visit(async (page) => {
    await go(page, "Open Obscura");
    const ask = button(page, "Ask for money");
    await ask.hover({ force: true });
    await page.mouse.down();
    await page.waitForTimeout(2200);
    await page.mouse.up();
    expect(await asked(page)).toBe(0);
    await click(page, "Ask for money");
    expect(await asked(page)).toBe(1);
    await go(page, "Withdraw");
    await go(page, "Back");
    await ask.focus();
    await page.keyboard.down("Space");
    await page.waitForTimeout(1700);
    await page.keyboard.up("Space");
    expect(await asked(page)).toBe(0);
    await page.keyboard.press("Space");
    expect(await asked(page)).toBe(1);
  });
});

test("a press isn't lost because other words finish fading in while it's held", async () => {
  await visit(async (page) => {
    await go(page, "Open Obscura");
    await go(page, "Dev");
    await go(page, "Back");
    await page.evaluate(async () => {
      const withdraw = [...document.querySelectorAll("main button")].find(
        (node) => node.textContent === "Withdraw",
      );
      const names = document.querySelector("nav h2");
      for (let left = Infinity; left > 100;) {
        await new Promise((resolve) => {
          requestAnimationFrame(resolve);
        });
        const [fade] = names?.getAnimations() ?? [];
        if (typeof fade?.startTime === "number")
          left =
            Number(fade.effect?.getComputedTiming().endTime) -
            Number(fade.currentTime);
      }
      const over = new Promise((resolve) => {
        names?.addEventListener("animationend", resolve, { once: true });
      });
      const [down, up] = [
        new PointerEvent("pointerdown", { bubbles: true }),
        { bubbles: true, detail: 1 },
      ];
      withdraw?.dispatchEvent(down);
      await over;
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
      withdraw?.dispatchEvent(new MouseEvent("click", up));
    });
    expect(await page.locator("h1").innerText()).toBe("Withdraw");
  });
});

test("Enter while a mouse button is held down too early changes nothing for the mouse", async () => {
  await visit(async (page) => {
    await click(page, "Open Obscura");
    const ask = button(page, "Ask for money");
    await ask.hover();
    await page.mouse.down();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(700);
    await page.mouse.up();
    expect(await asked(page)).toBe(0);
    await click(page, "Ask for money");
    expect(await asked(page)).toBe(1);
  }, still);
});

test("what counts is when a click was made, not when it arrives", async () => {
  await visit(async (page) => {
    await go(page, "Open Obscura");
    await page.evaluate(async () => {
      const [ask] = [...document.querySelectorAll("main button")].filter(
        (node) => node.textContent === "Ask for money",
      );
      await new Promise((resolve) => {
        document.addEventListener("animationstart", resolve, { once: true });
      });
      const early = new MouseEvent("click", { bubbles: true, detail: 1 });
      await new Promise((resolve) => {
        document.addEventListener("animationend", ({ target }) => {
          if (target instanceof Element && target.contains(ask ?? null))
            setTimeout(resolve, 50);
        });
      });
      ask?.dispatchEvent(early);
    });
    expect(await asked(page)).toBe(0);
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
  await visit(
    async (page) => {
      await go(page, "To room");
      await go(page, "To street");
      expect(await page.content()).not.toMatch(/Maya|Nila|Omar|Corner/);
    },
    {},
    every,
  );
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
  const paths = [
    ["To room", "To street"],
    ["To door", "To street"],
    ["Pay Dev", "To street"],
    ["To room", "Pay Dev", "To door"],
    ["Pay new", "To door", "To street"],
  ];
  const cuts = [
    "To street",
    "Pay Dev,To door",
    "Pay new,To door",
    "Street,To door",
    "Street,Pay Dev",
    "Street,Pay new",
  ];
  const seen: Record<string, Buffer> = {};
  const wrong: string[] = [];
  for (const options of [still, {}])
    await visit(
      async (page) => {
        for (const path of paths)
          for (const [step, name] of path.entries()) {
            await go(page, name);
            const before = path[step - 1] ?? "Street";
            const cut = cuts.find((one) => `${before},${name}`.endsWith(one));
            if (cut === undefined) continue;
            await page.waitForTimeout(120);
            const there = (seen[name] ??= await page.screenshot());
            const points = await differs(page, there);
            if (points > 1000)
              wrong.push(`${path.join()}: ${points.toString()}`);
          }
      },
      options,
      every,
    );
  expect(wrong).toEqual([]);
});

test.concurrent.each([
  ["Late", 1440, 900],
  ["Loading", 1440, 900],
  ["Late", 390, 844],
  ["Loading", 390, 844],
] as const)(
  "a list that arrives in the middle of a move waits until it's over, and a press on it half a second more: %s, %i x %i",
  async (kind, width, height) => {
    await visit(
      async (page) => {
        const list = page.locator("nav");
        for (const from of ["To street", "To door"]) {
          if (from === "To door") {
            await go(page, "To room");
            await go(page, from);
          }
          await page.waitForTimeout(1300);
          await click(page, kind);
          await page.getByText(kind.toLowerCase(), { exact: true }).waitFor();
          await page.waitForTimeout(600);
          const appears = page.evaluate(
            async () =>
              new Promise<number>((resolve) => {
                const seen = new MutationObserver(() => {
                  if (document.querySelector("nav") === null) return;
                  seen.disconnect();
                  resolve(performance.now());
                });
                seen.observe(document.body, { childList: true, subtree: true });
              }),
          );
          await go(page, "To room");
          await page.waitForTimeout(450);
          expect([from, await list.count()]).toEqual([from, 0]);
          await list.waitFor();
          const left = (await moves(page)).filter((node) => node !== "<i></i>");
          expect([from, ...left]).toEqual([from]);
          const { at } = await go(page, "Maya");
          expect([from, at - (await appears) > 480]).toEqual([from, true]);
          await go(page, "To street");
        }
      },
      { viewport: { width, height } },
      every,
    );
  },
);

test.each([
  { width: 1366, height: 650 },
  { width: 2560, height: 1080 },
  { width: 844, height: 390 },
  wide,
])(
  "the picture of the door is whole while it glides in, on %o",
  async (viewport) => {
    await visit(
      async (page) => {
        const { width, height } = await page
          .locator(".scene .door")
          .evaluate((node) => node.getBoundingClientRect());
        expect(height).toBeGreaterThanOrEqual(Math.min(width * 0.562, 5000));
      },
      { viewport },
      every,
    );
  },
);

test("with high contrast on a wide page, the people's buttons stay easy to hit", async () => {
  await visit(
    async (page) => {
      await go(page, "Open Obscura");
      const box = await button(page, "Maya").boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
    },
    { forcedColors: "active" },
  );
});

test.concurrent.each(["Few", "Long", "Nobody", "Crowd", "No list"])(
  "with the list %s, every move ends where the place rests, also after resizing in the middle of it",
  async (list) => {
    const path = [
      "To room",
      "To door",
      "To room",
      "Pay new",
      "To room",
      "Pay Dev",
      "To room",
    ];
    const rest: Buffer[] = [];
    const walk = async (page: Page, use: (step: number) => Promise<void>) => {
      await click(page, list);
      for (const [step, name] of path.entries()) {
        await go(page, name);
        await use(step);
      }
    };
    await visit(
      async (page) =>
        walk(page, async () => {
          await page.waitForTimeout(100);
          rest.push(await page.screenshot());
        }),
      still,
      every,
    );
    await visit(
      async (page) => {
        const jumps: string[] = [];
        await walk(page, async (step) => {
          await page.waitForTimeout(350);
          await page.setViewportSize({ width: 1100, height: 760 });
          await page.waitForTimeout(100);
          await page.setViewportSize(wide);
          const there = rest[step];
          if (there === undefined) throw new Error("no picture");
          await justBeforeTheEnd(page);
          const end = await differs(page, there, await drawn(page));
          await finish(page);
          await page.waitForTimeout(200);
          const after = await differs(page, there);
          // Letters may still sit a fraction of a point away: that's below 1000 of 324,000.
          if (Math.max(end, after) > 1000)
            jumps.push(
              `${path[step] ?? ""}: ${end.toString()}, ${after.toString()}`,
            );
        });
        expect(jumps).toEqual([]);
      },
      {},
      every,
    );
  },
);
