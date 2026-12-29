import { execFileSync } from "node:child_process";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usdcUnits } from "@obscura/money";
import { pretendUmbra } from "@obscura/pretend-umbra";
import type { Order, Umbra } from "@obscura/umbra";
import type { openPayments } from "@obscura/umbra/payments";
import type { BrowserContext, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { expect, test, vi } from "vitest";
import { person, withWallets } from "./fake-wallets.ts";
import { serve } from "./serve.ts";
import { enter, everyFile } from "./steps.ts";

vi.setConfig({ testTimeout: 60_000 });

type Asked = "rules" | "account" | "quote" | "pay";
declare global {
  interface Window {
    list: ReturnType<typeof openPayments>;
    umbra: <Method extends Asked>(
      method: Method,
      input: Parameters<Umbra[Method]>,
    ) => ReturnType<Umbra[Method]>;
    sealing: () => Promise<void>;
  }
}

/** One computer whose browser can be killed. Umbra lives on outside it. */
async function computer(stack: AsyncDisposableStack) {
  vi.stubEnv("NODE_ENV", "production");
  const site = await serve("packages/safe-page/page");
  stack.defer(async () => site.close());
  const folder = stack.use(await mkdtempDisposable(join(tmpdir(), "browser-")));
  const { address, key } = person();
  const world = pretendUmbra({ landBy: "before", keepsStopped: true });
  await world.join("payer", { units: 0n, wallet: address });
  const bob = await world.join("bob", { units: 0n });
  const first = await world.open("payer");
  const his = await world.open("bob");
  for (const tab of [first, his]) await tab.register();
  for (let note = 0; note < 4; note++)
    await world.arrive("payer", { units: 1_200000n });
  await world.close(first);
  await world.wait(10n);

  const said: string[] = [];
  const when: { sealing?: () => unknown; asked?: () => unknown } & {
    answered?: () => unknown;
  } = {};
  const tabs = new Set<Umbra>();
  let context: BrowserContext | undefined;
  stack.defer(async () => context?.close());

  async function start() {
    const fresh = await chromium.launchPersistentContext(folder.path, {
      channel: "chromium",
    });
    fresh.on("console", (message) => {
      if (!message.location().url.endsWith("/favicon.ico"))
        said.push(message.text());
    });
    fresh.on("weberror", (error) => said.push(error.error().message));
    await fresh.exposeFunction("sealing", async () => when.sealing?.());
    await fresh.addInitScript(() => {
      if (!isSecureContext) return;
      const { subtle } = crypto;
      const encrypt = subtle.encrypt.bind(subtle);
      subtle.encrypt = async (...input) => {
        await window.sealing();
        return encrypt(...input);
      };
    });
    return fresh;
  }
  /** Opens a tab, the room and the list, as the app will. */
  async function visit() {
    context ??= await start();
    const page = await context.newPage();
    const app = await world.open("payer", "laptop");
    tabs.add(app);
    await page.exposeFunction(
      "umbra",
      async (method: Asked, input: never[]) => {
        if (method === "pay") await when.asked?.();
        const answer: unknown = await Reflect.apply(app[method], app, input);
        if (method === "pay") await when.answered?.();
        return answer;
      },
    );
    await withWallets(page, [{ name: "Phantom", keys: { [address]: key } }]);
    await page.goto(site.url);
    await openList(page);
    return page;
  }
  async function openList(page: Page) {
    await page.waitForFunction(() => "parts" in window);
    await enter(page, address);
    await page.evaluate(async () => {
      const state = window.room.state();
      if (state.step !== "open") throw new Error(state.step);
      const { umbra } = window;
      window.list = window.parts.openPayments(
        {
          address: "",
          register: async () => ({ state: "unknown" }),
          rules: async () => umbra("rules", []),
          account: async () => umbra("account", []),
          quote: async (order) => umbra("quote", [order]),
          pay: async (...input) => umbra("pay", input),
        },
        state,
        "usdc",
      );
      await window.list.settle();
    });
  }
  async function kill() {
    execFileSync("pkill", ["-KILL", "-f", `user-data-dir=${folder.path}`]);
    await context?.close().catch(() => {});
    context = undefined;
    for (const app of tabs) await world.close(app);
    tabs.clear();
    delete when.sealing;
    delete when.asked;
    delete when.answered;
  }
  const arrived = async () => (await his.account())?.history.length;
  const onDisk = async (word: string) => {
    const files = await everyFile(folder.path);
    const ours = files.filter((file) => file.includes("IndexedDB"));
    const all = await Promise.all(ours.map(async (file) => readFile(file)));
    return all.some((bytes) => bytes.includes(word));
  };
  const send = {
    action: "send",
    amount: usdcUnits(1_000000n),
    to: bob.address,
  } as const satisfies Order;
  return { world, visit, openList, kill, when, said, send, arrived, onDisk };
}

const states = async (page: Page) =>
  page.evaluate(async () => {
    await window.list.settle();
    return window.list.state().payments?.map(({ state }) => state);
  });
const ask = async (page: Page, order: Order) =>
  page.evaluate(async (one) => {
    const offer = await window.list.ask(one);
    return typeof offer === "string" ? offer : "offered";
  }, order);
const pay = async (page: Page, order: Order) =>
  page.evaluate(async (one) => {
    const offer = await window.list.ask(one);
    if (typeof offer === "string") return offer;
    const answer = await window.list.pay(offer);
    return typeof answer === "string" ? answer : answer.state;
  }, order);

type Moment = "sealing" | "asked" | "proving" | "sent" | "answered";
test.each<[string, Moment, string[], string[]]>([
  ["before saving", "sealing", [], []],
  ["after saving", "asked", ["open"], ["not-paid"]],
  ["while preparing", "proving", ["open"], ["not-paid"]],
  ["after sending", "sent", ["open"], ["paid"]],
  ["after the answer", "answered", ["paid"], ["paid"]],
])(
  "a browser killed %s finds the right list, and nothing goes out twice",
  async (_, moment, reopened, settled) => {
    await using stack = new AsyncDisposableStack();
    const all = await computer(stack);
    const { world, visit, kill, when, send, arrived, onDisk } = all;
    const page = await visit();
    const killed = Promise.withResolvers<void>();
    const die = async () => {
      await kill();
      killed.resolve();
      await new Promise<never>(() => {});
    };
    if (moment === "proving" || moment === "sent")
      await world.during(moment, die);
    else when[moment] = die;
    await world.next({ answer: "moved", lands: 5n });
    await Promise.all([killed.promise, pay(page, send).catch(() => {})]);

    expect(await onDisk("obscura")).toBe(true);
    for (const word of [send.to, "1000000", "1150000", "withdraw", "payments"])
      expect(await onDisk(word)).toBe(false);

    const again = await visit();
    expect(await states(again)).toEqual(reopened);
    expect(await ask(again, send)).toBe(
      reopened[0] === "open" ? "open" : "offered",
    );
    await world.forget();
    await world.wait(6000n);
    expect(await states(again)).toEqual(settled);
    const went = settled[0] === "paid";
    expect(await arrived()).toBe(went ? 1 : 0);
    if (!went) await pay(again, send);
    expect(await arrived()).toBe(1);
    expect(all.said).toEqual([]);
  },
);

test.each(["the room locks", "another tab opens"])(
  "a payment under way when %s comes back open, and goes out once",
  async (how) => {
    await using stack = new AsyncDisposableStack();
    const all = await computer(stack);
    const { world, visit, openList, send, arrived } = all;
    let page = await visit();
    const preparing = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    await world.during("proving", async () => {
      preparing.resolve();
      await go.promise;
    });
    await world.next({ answer: "moved", lands: 5n });
    const first = pay(page, send).catch(() => "gone");
    await preparing.promise;
    if (how === "the room locks") {
      await page.evaluate(() => {
        window.room.lock();
      });
      await page.waitForFunction(() => !("room" in window));
      await openList(page);
    } else page = await visit();
    expect(await states(page)).toEqual(["open"]);
    expect(await ask(page, send)).toBe("open");
    go.resolve();
    expect(["gone", "locked"]).toContain(await first);
    await world.wait(5n);
    expect(await states(page)).toEqual(["paid"]);
    expect(await arrived()).toBe(1);
    expect(all.said).toEqual([]);
  },
);
