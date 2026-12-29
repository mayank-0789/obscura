import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import type { Answer } from "./fake-wallets.ts";

export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export async function press(page: Page, name: string): Promise<void> {
  await button(page, name).waitFor();
  await page.clock.fastForward(500);
  await button(page, name).click();
}
export const title = async (page: Page, name: string): Promise<void> =>
  page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
export const says = async (page: Page, line: string): Promise<void> =>
  page.getByRole("status").getByText(line, { exact: true }).waitFor();
export const words = async (page: Page): Promise<string> =>
  page.evaluate(() => document.body.innerText);

export async function ask(page: Page, name = "Phantom"): Promise<void> {
  await press(page, name);
  await title(page, `Look for ${name}`);
}
export async function connect(page: Page, address: string): Promise<void> {
  await ask(page);
  await page.evaluate((one) => window.fakes[0]?.answer(one), address);
  await title(page, "Phantom is connected");
}
export async function askToSign(page: Page): Promise<void> {
  await press(page, "Open my room");
  await title(page, "Look for Phantom");
}
export const answer = async (page: Page, how: Answer = "yes"): Promise<void> =>
  page.evaluate(async (one) => window.fakes[0]?.sign(one), how);
export async function openRoom(page: Page, address: string): Promise<void> {
  await connect(page, address);
  await askToSign(page);
  await answer(page);
  await title(page, "Your room is open");
}

/** Opens the room on the page with the parts, using the first fake wallet. */
export const enter = async (page: Page, address: string): Promise<void> =>
  page.evaluate(async (who) => {
    const room = window.parts.watchRoom();
    window.room = room;
    const reached = async (step: string) =>
      new Promise<void>((done) => {
        const look = () => {
          if (room.state().step === step) done();
        };
        room.subscribe(look);
        look();
      });
    await reached("choose");
    room.choose("Phantom");
    window.fakes[0]?.answer(who);
    await reached("connected");
    room.open();
    await window.fakes[0]?.sign("yes");
    await reached("open");
  }, address);

export async function everyFile(folder: string): Promise<string[]> {
  const files = await readdir(folder, { recursive: true, withFileTypes: true });
  return files
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name));
}

export async function withClock(
  context: BrowserContext,
  time?: Date,
): Promise<void> {
  await context.addInitScript(() => {
    window.arrival = performance.getEntriesByType("navigation");
  });
  await context.clock.install(time === undefined ? {} : { time });
  await context.addInitScript(() => {
    performance.getEntriesByType = () => window.arrival;
  });
}

type Entry = { name: IDBValidKey; value: unknown };
type Tools = Readonly<{
  inTheBox: (use: (store: IDBObjectStore) => unknown) => Promise<void>;
  wrap: (
    owner: object,
    name: string,
    use: (call: () => unknown, input: unknown[]) => unknown,
  ) => void;
  entries: () => Promise<Entry[]>;
  put: (name: IDBValidKey, value: unknown) => Promise<void>;
}>;

export async function withTools(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    window.tools = {
      inTheBox: async (use) => {
        const opening = indexedDB.open("obscura");
        await new Promise((done) => {
          opening.addEventListener("success", done);
        });
        const store = opening.result
          .transaction("box", "readwrite")
          .objectStore("box");
        use(store);
        await new Promise((done) => {
          store.transaction.addEventListener("complete", done);
        });
        opening.result.close();
      },
      wrap: (owner, name, use) => {
        const real: unknown = Reflect.get(owner, name);
        if (typeof real !== "function") throw new Error(name);
        Object.defineProperty(owner, name, {
          value: new Proxy(real, {
            apply: (target, self, input: unknown[]) =>
              use((): unknown => Reflect.apply(target, self, input), input),
          }),
        });
      },
      entries: async () => {
        const all = await indexedDB.databases();
        if (!all.some(({ name }) => name === "obscura")) return [];
        const entries: Entry[] = [];
        await window.tools.inTheBox((store) => {
          const cursors = store.openCursor();
          cursors.addEventListener("success", () => {
            const cursor = cursors.result;
            if (cursor === null) return;
            entries.push({ name: cursor.key, value: cursor.value });
            cursor.continue();
          });
        });
        return entries;
      },
      put: async (name, value) =>
        window.tools.inTheBox((store) => store.put(value, name)),
    };
  });
}

declare global {
  interface Window {
    arrival: PerformanceEntryList;
    room: ReturnType<Window["parts"]["watchRoom"]>;
    tools: Tools;
  }
}
