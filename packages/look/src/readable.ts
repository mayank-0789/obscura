import type { Page } from "playwright";

type Box = Readonly<{
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  colour: string;
  needs: number;
}>;

async function words(page: Page): Promise<Box[]> {
  return page.evaluate(() => {
    const found: Box[] = [];
    const root = document.querySelector("#app");
    if (root === null) return found;
    const add = (
      text: string,
      area: DOMRect,
      colour: string,
      needs: Element | number,
    ) => {
      if (area.width <= 2 || area.height <= 1) return;
      let least = needs;
      if (typeof least !== "number") {
        const font = least.computedStyleMap().get("font-size");
        least = font instanceof CSSUnitValue && font.value >= 24 ? 3 : 4.5;
      }
      found.push({
        text: text.trim().slice(0, 30),
        x: area.x + scrollX,
        y: area.y + scrollY,
        width: area.width,
        height: area.height,
        colour,
        needs: least,
      });
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() !== null) {
      const text = walker.currentNode.textContent ?? "";
      const node = walker.currentNode.parentElement;
      if (
        node === null ||
        text.trim() === "" ||
        node.clientWidth === 1 ||
        !node.checkVisibility({
          visibilityProperty: true,
          opacityProperty: true,
        })
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      for (const area of range.getClientRects())
        add(text, area, getComputedStyle(node).color, node);
    }
    for (const box of root.querySelectorAll<HTMLInputElement>(
      "input, textarea",
    )) {
      const text = box.value === "" ? box.placeholder : box.value;
      const area = box.getBoundingClientRect();
      if (text !== "") add(text, area, getComputedStyle(box).color, box);
      const line = box.matches("textarea") ? box : box.parentElement;
      if (line === null) continue;
      const { x, width, bottom } = line.getBoundingClientRect();
      const { borderBottomColor, borderBottomWidth } = getComputedStyle(line);
      const thick = borderBottomWidth === "0px" ? 0 : 3;
      add(
        `line under ${text}`,
        new DOMRect(x, bottom - 1, width, thick),
        thick === 0 ? "transparent" : borderBottomColor,
        3,
      );
    }
    return found;
  });
}

const quiet =
  "#app *, #app *::placeholder { color: transparent !important; caret-color: transparent !important; border-color: transparent !important; } #app svg { visibility: hidden !important; }";

export async function readable(page: Page): Promise<string[]> {
  const boxes = await words(page);
  if (boxes.length === 0) return ["no words found"];
  const reader = await page.context().browser()?.newPage();
  if (reader === undefined) throw new Error("no browser");
  await page.evaluate((rules) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rules);
    document.adoptedStyleSheets = [sheet];
  }, quiet);
  const { tall, height } = await page.evaluate(() => ({
    tall: document.documentElement.scrollHeight,
    height: innerHeight,
  }));
  const faint: string[] = [];
  const left = new Set(boxes);
  for (let top = 0; left.size > 0 && top < tall; top += height / 2) {
    const at = await page.evaluate((y) => {
      scrollTo(0, y);
      return scrollY;
    }, top);
    const here = [...left].filter(
      (box) => box.y >= at && box.y + box.height <= at + height,
    );
    for (const box of here) left.delete(box);
    const picture = await page.screenshot({ animations: "disabled" });
    const shown = here.map((box) => ({ ...box, y: box.y - at }));
    faint.push(...(await compare(reader, picture, shown)));
  }
  await page.evaluate(() => {
    document.adoptedStyleSheets = [];
    scrollTo(0, 0);
  });
  await reader.close();
  return [...faint, ...[...left].map((box) => `${box.text}: never seen`)];
}

async function compare(reader: Page, picture: Buffer, all: Box[]) {
  return reader.evaluate(
    async ({ png, boxes }) => {
      const bytes = Uint8Array.from(atob(png), (letter) =>
        letter.charCodeAt(0),
      );
      const image = await createImageBitmap(new Blob([bytes]));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const pen = canvas.getContext("2d", { willReadFrequently: true });
      if (pen === null) throw new Error("no canvas");
      pen.drawImage(image, 0, 0);
      const curve = Array.from({ length: 256 }, (_, i) =>
        i <= 10 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4,
      );
      const light = (data: Uint8ClampedArray, at: number) => {
        const [red = 0, green = 0, blue = 0] = [0, 1, 2].map(
          (part) => curve[data[at + part] ?? 0],
        );
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };
      const ink = (colour: string) => {
        const dot = new OffscreenCanvas(1, 1).getContext("2d");
        if (dot === null) throw new Error("no canvas");
        dot.fillStyle = colour;
        dot.fillRect(0, 0, 1, 1);
        return light(dot.getImageData(0, 0, 1, 1).data, 0);
      };
      return boxes.flatMap((box) => {
        const x = Math.max(0, Math.floor(box.x));
        const y = Math.max(0, Math.floor(box.y));
        const width = Math.min(image.width - x, Math.ceil(box.width));
        const height = Math.min(image.height - y, Math.ceil(box.height));
        if (width < 1 || height < 1) return [`${box.text}: outside the page`];
        const { data } = pen.getImageData(x, y, width, height);
        const own = ink(box.colour);
        const ratios: number[] = [];
        for (let at = 0; at < data.length; at += 4) {
          const behind = light(data, at);
          ratios.push(
            (Math.max(own, behind) + 0.05) / (Math.min(own, behind) + 0.05),
          );
        }
        ratios.sort((a, b) => a - b);
        const worst = ratios[Math.floor(ratios.length * 0.02)] ?? 0;
        return worst < box.needs
          ? [
              `${box.text}: ${worst.toString().slice(0, 4)} of ${box.needs.toString()}`,
            ]
          : [];
      });
    },
    { png: picture.toString("base64"), boxes: all },
  );
}
