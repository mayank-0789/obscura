import axe, { type AxeResults } from "axe-core";
import type { Page } from "playwright-core";
import { readable } from "./readable.ts";

export const wide = { width: 1440, height: 900 };
const narrow = { width: 360, height: 640 };
const sizes = [
  [1440, 900],
  [1280, 585],
  [1024, 768],
  [965, 560],
  [1280, 1024],
  [1920, 950],
  [1024, 1366],
  [1080, 1920],
  [1100, 1000],
  [720, 450],
  [360, 640],
  [320, 640],
] as const;

const askedFor = async (page: Page) =>
  (await page.requests()).filter((request) => !request.isNavigationRequest());

/** Everything this page asked for has come or failed, and it asked for nothing new for half a second. The browser's own word for that sometimes never comes. */
export async function allLoaded(page: Page): Promise<void> {
  for (;;) {
    const requests = await askedFor(page);
    await Promise.all(
      requests.map(async (request) => {
        // Its sizes are known once it's here. `finished` would miss what ended before anybody listened.
        if ((await request.response()) !== null) await request.sizes();
      }),
    );
    await page.waitForTimeout(500);
    if ((await askedFor(page)).at(-1) === requests.at(-1)) return;
  }
}

export async function atEverySize(page: Page): Promise<string[]> {
  const wrong: string[] = [];
  await allLoaded(page);
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    const found = [
      ...(await readable(page)),
      ...(await sideways(page)),
      ...(await overWindows(page)),
    ];
    wrong.push(
      ...found.map(
        (what) => `${width.toString()}x${height.toString()} ${what}`,
      ),
    );
  }
  return wrong;
}

/** Stops every movement at this moment, in milliseconds from its start. */
export async function hold(page: Page, moment: number): Promise<void> {
  await page.evaluate(async (time) => {
    for (const move of document.getAnimations()) {
      move.pause();
      move.currentTime = time;
    }
    // Large pictures need a moment until they're drawn in their new place.
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }, moment);
}

/** Checks the page at each of these moments of the move that has just begun. Words may come late or glide in from outside, but must be there at the last one. */
export async function whileMoving(
  page: Page,
  moments: readonly number[],
): Promise<string[]> {
  const wrong: string[] = [];
  const bars: boolean[] = [];
  for (const moment of moments) {
    await hold(page, moment);
    bars.push(
      await page.evaluate(
        () => innerWidth > document.documentElement.clientWidth,
      ),
    );
    const found = [
      ...(await readable(page, [], "allow")),
      ...(await page.evaluate(() => {
        const { scrollWidth, clientWidth } = document.documentElement;
        return scrollWidth > clientWidth ? ["wider than the window"] : [];
      })),
    ];
    wrong.push(
      ...found
        .filter(
          (what) =>
            moment === moments.at(-1) ||
            !(what === "no words found" || what.endsWith(": never seen")),
        )
        .map((what) => `${moment.toString()} ms ${what}`),
    );
  }
  if (new Set(bars).size > 1)
    wrong.push(`a scrollbar comes or goes: ${bars.join()}`);
  return wrong;
}

export async function withoutPictures(page: Page): Promise<string[]> {
  const first = await readable(page);
  await page.setViewportSize(narrow);
  return [...first, ...(await readable(page))];
}

export async function sideways(page: Page, font = true): Promise<string[]> {
  return page.evaluate((exact) => {
    const wrong: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) wrong.push("page");
    for (const node of document.querySelectorAll<HTMLElement>("#app *")) {
      if (!node.checkVisibility({ visibilityProperty: true })) continue;
      if (node.closest("[aria-hidden=true]") !== null) continue;
      const area = node.getBoundingClientRect();
      if (area.width > 2 && (area.right > innerWidth + 1 || area.left < -1))
        wrong.push(`outside: ${node.textContent.slice(0, 40)}`);
      if (
        (node.scrollWidth > node.clientWidth + 2 ||
          (exact &&
            node.matches("textarea") &&
            node.scrollHeight > node.clientHeight + 2)) &&
        node.clientWidth > 2 &&
        getComputedStyle(node).overflowX !== "visible"
      )
        wrong.push(`cut off: ${node.textContent.slice(0, 40)}`);
    }
    return wrong;
  }, font);
}

async function overWindows(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const [windows = [], boxes = []] = [
      ".scene [data-window]",
      "main button, main li, main dl > div",
    ].map((selector) =>
      [...document.querySelectorAll(selector)]
        .filter((node) => node.checkVisibility({ visibilityProperty: true }))
        .map((node) => ({
          text: node.textContent,
          area: node.getBoundingClientRect(),
        })),
    );
    const main = document.querySelector("main");
    if (main === null) return ["no main"];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() !== null) {
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      for (const area of range.getClientRects())
        boxes.push({ text: walker.currentNode.textContent ?? "", area });
    }
    return boxes
      .filter(({ area }) =>
        windows.some(
          ({ area: window }) =>
            area.width > 2 &&
            area.right > window.left &&
            area.left < window.right &&
            area.bottom > window.top &&
            area.top < window.bottom,
        ),
      )
      .map(({ text }) => `over a window: ${text.slice(0, 40)}`);
  });
}

export async function whileZooming(
  page: Page,
  width: number,
  height: number,
): Promise<string[]> {
  const wrong: string[] = [];
  const steps: { text: string; size: number }[][] = [];
  for (const zoom of [1, 1.1, 1.25, 1.5, 2, 3, 4]) {
    await page.setViewportSize({
      width: Math.round(width / zoom),
      height: Math.round(height / zoom),
    });
    const found = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          "h1, h2, dt, dd, label, textarea, button, p, output, p > span, strong > span",
        ),
      ]
        .filter(
          (node) =>
            node.checkVisibility() &&
            node.clientWidth !== 1 &&
            node.textContent !== "",
        )
        .map((node) => {
          const font = node.computedStyleMap().get("font-size");
          return {
            text: node.textContent.slice(0, 40),
            size: font instanceof CSSUnitValue ? font.value : 0,
          };
        }),
    );
    steps.push(found.map(({ text, size }) => ({ text, size: size * zoom })));
    wrong.push(...(await sideways(page)));
  }
  const first = steps[0] ?? [];
  if (first.length < 4) wrong.push("fewer than four texts");
  if (first.filter(({ size }) => size < 24).length < 2)
    wrong.push("fewer than two small texts");
  for (const [i, { text, size }] of first.entries()) {
    const growth = steps.map((step) => (step[i]?.size ?? 0) / size);
    if (growth.some((one, at) => one < (growth[at - 1] ?? 1)))
      wrong.push(`shrinks: ${text}`);
    if ((growth.at(-1) ?? 0) < 2) wrong.push(`never doubles: ${text}`);
    if (size < 24 && (growth[4] ?? 0) < 1.99)
      wrong.push(`not doubled at 200%: ${text}`);
  }
  return wrong;
}

export async function named(page: Page): Promise<string[]> {
  await page.clock.resume();
  await page.evaluate(axe.source);
  const result = await page.evaluate<AxeResults>(
    "axe.run({ rules: { 'color-contrast': { enabled: false } } })",
  );
  const wrong = [...result.violations, ...result.incomplete].map(
    (rule) => rule.id,
  );
  if ((await page.getByRole("heading", { level: 1 }).count()) !== 1)
    wrong.push("not one title");
  if ((await page.getByRole("status").count()) !== 1)
    wrong.push("not one status");
  return wrong;
}

export async function byKeyboard(page: Page): Promise<string[]> {
  const wrong: string[] = [];
  for (const viewport of [wide, narrow]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => {
      scrollTo(0, 0);
    });
    await page.mouse.click(3, 3);
    const parts = await page
      .locator("#app button:visible, #app textarea:visible")
      .count();
    if (parts === 0) wrong.push("nothing to reach");
    const seen = new Set<string>();
    const colours: string[] = [];
    for (let i = 0; i < parts; i++) {
      await page.keyboard.press("Tab");
      const mark = await page.evaluate(() => {
        const node = document.activeElement;
        if (!(node instanceof HTMLElement)) return null;
        const area = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const box = node.matches("textarea");
        return {
          id: `${node.tagName} ${node.innerText} ${area.x.toString()} ${area.y.toString()}`,
          colour: box ? null : style.outlineColor,
          shown: box
            ? style.borderBottomWidth === "3px"
            : style.outlineStyle === "solid" && style.outlineWidth === "3px",
          inside: area.top >= -1 && area.bottom <= innerHeight + 1,
        };
      });
      if (mark === null || !mark.shown || !mark.inside)
        wrong.push(`not shown or not in view: ${mark?.id ?? "nothing"}`);
      seen.add(mark?.id ?? "");
      if (mark?.colour != null) colours.push(mark.colour);
    }
    if (seen.size !== parts) wrong.push("some parts are never reached");
    const rings = await page
      .locator("#app button:visible")
      .evaluateAll((nodes, seenColours) => {
        scrollTo(0, 0);
        return nodes.map((node, i) => {
          const { x, bottom, width } = node.getBoundingClientRect();
          return {
            text: `ring around ${node.textContent}`,
            x,
            y: bottom + 4,
            width,
            height: 3,
            colour: seenColours[i] ?? "",
            needs: 3,
          };
        });
      }, colours);
    if (rings.length !== colours.length) wrong.push("a ring has no colour");
    wrong.push(...(await readable(page, rings)));
  }
  return wrong;
}

export async function inHighContrast(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const areas: { text: Node; area: DOMRect; near: Element | null }[] = [];
    const root = document.querySelector("#app");
    const scene = document.querySelector(".scene");
    if (root === null || scene === null) return ["no page"];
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
            text: walker.currentNode,
            area,
            near: node.parentElement,
          });
    }
    const wrong = areas.flatMap((one, i) =>
      areas.slice(i + 1).flatMap((two) => {
        const across =
          Math.min(one.area.right, two.area.right) -
          Math.max(one.area.left, two.area.left);
        const down =
          Math.min(one.area.bottom, two.area.bottom) -
          Math.max(one.area.top, two.area.top);
        return across > 2 &&
          down > 4 &&
          (one.text === two.text || one.near !== two.near)
          ? [`${one.text.nodeValue ?? ""} covers ${two.text.nodeValue ?? ""}`]
          : [];
      }),
    );
    if (getComputedStyle(scene).opacity !== "0") wrong.push("pictures stay");
    for (const node of root.querySelectorAll("main button")) {
      const style = getComputedStyle(node);
      if (
        style.borderTopStyle !== "solid" &&
        style.textDecorationLine !== "underline"
      )
        wrong.push(`no edge: ${node.textContent}`);
    }
    return wrong;
  });
}
