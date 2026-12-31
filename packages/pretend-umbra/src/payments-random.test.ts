import { usdcUnits } from "@obscura/money";
import {
  type Account,
  type Order,
  type PaymentId,
  readMessage,
  type Umbra,
} from "@obscura/umbra";
import { openPayments, type Payment } from "@obscura/umbra/payments";
import * as fc from "fast-check";
import { expect, test } from "vitest";
import { type Fate, pretendUmbra, type Settings } from "./pretend-umbra.ts";

type List = ReturnType<typeof openPayments>;
type Moment =
  | "never"
  | "before saving"
  | "after saving"
  | "while preparing"
  | "after sending"
  | "after the answer";
type Step =
  | { do: "press"; which: number; fate: Fate; killed: Moment; twice: boolean }
  | { do: "elsewhere"; which: number }
  | { do: "wait" | "lag"; slots: bigint }
  | { do: "settle" | "reopen" | "lose" | "copy" | "put back" };

const longest = { deposit: 300n, send: 4200n, withdraw: 20000n, merge: 20000n };
const lands = fc.oneof(
  fc.constantFrom(1n, 2n, 20n, 250n),
  fc.bigInt({ min: 1n, max: 4000n }),
);
const fate: fc.Arbitrary<Fate> = fc.oneof(
  fc.record({ answer: fc.constant("moved" as const), lands }),
  fc.record({
    answer: fc.constantFrom("pending", "failed", "none"),
    lands: fc.option(lands),
  }),
);
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("press" as const),
      which: fc.nat(7),
      fate,
      killed: fc.constantFrom<Moment[]>(
        "never",
        "never",
        "never",
        "before saving",
        "after saving",
        "while preparing",
        "after sending",
        "after the answer",
      ),
      twice: fc.boolean(),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("wait" as const),
      slots: fc.constantFrom(1n, 2n, 30n, 301n, 4300n, 6100n, 20900n),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("lag" as const),
      slots: fc.constantFrom(0n, 2n, 100n, 4000n),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("elsewhere" as const),
      which: fc.nat(7),
    }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constantFrom(
        "settle",
        "settle",
        "reopen",
        "lose",
        "copy",
        "put back",
      ),
    }),
  },
);

const numberOf = (message: Uint8Array | null) =>
  message === null ? null : readMessage(message).id;
/** The same payment as far as the history shows it. */
const same = (a: Order, b: Order) =>
  a.action === "merge" || b.action === "merge"
    ? a.action === b.action
    : a.action === b.action &&
      a.amount.raw === b.amount.raw &&
      (a.action === "deposit" || a.to === b.to);

/** Waits for work that may never end because its page is gone. */
async function within(work: Promise<unknown>) {
  const still = { waiting: true };
  const end = () => {
    still.waiting = false;
  };
  work.then(end, end);
  for (let turn = 0; turn < 500 && still.waiting; turn++)
    await Promise.resolve();
}

async function live(
  settings: Partial<Settings>,
  notes: bigint[],
  loses: "list" | "umbra",
  mergeFee: bigint,
  steps: Step[],
) {
  // The test sees every number. The list only sees those of sends.
  const world = pretendUmbra({ ...settings, messages: "all" });
  const me = await world.join("payer", { units: 50_000000n });
  const bob = await world.join("bob", { units: 0n });
  const eve = await world.join("eve", { units: 0n });
  const first = await world.open("payer");
  for (const tab of [first, await world.open("bob"), await world.open("eve")])
    await tab.register();
  for (const units of notes) await world.arrive("payer", { units });
  await world.close(first);
  await world.wait(10n);
  const charge = async (units: bigint) => {
    const fee = { relayerFee: usdcUnits(units) };
    const merge = { relayerFee: usdcUnits(mergeFee) };
    await world.set({ terms: { send: fee, withdraw: fee, merge } });
  };
  await charge(150000n);

  const small = usdcUnits(250000n);
  const large = usdcUnits(1_000000n);
  const orders: Order[] = [
    { action: "send", to: bob.address, amount: small },
    { action: "send", to: eve.address, amount: large },
    { action: "withdraw", to: bob.wallet, amount: small },
    { action: "withdraw", to: me.wallet, amount: small },
    { action: "deposit", to: bob.address, amount: large },
    { action: "deposit", to: eve.address, amount: large },
    { action: "deposit", to: me.address, amount: large },
    { action: "merge" },
  ];
  const pick = (which: number) => orders[which] ?? { action: "merge" };
  const mine = (order: Order) =>
    order.action === "merge" || order.to === me.wallet;
  const ordered = new Map<PaymentId, Order>();
  const over = new Set<PaymentId>();
  const orderOf = (message: Uint8Array | null) =>
    ordered.get(numberOf(message) ?? "0-0-0-0-0");

  let computer = "laptop";
  let behind = 0n;
  let saved: string | undefined;
  let older: { saved: string | undefined } | undefined;
  let page: { app: Umbra; list: List; stop: AbortController } | undefined;
  let killed: Moment = "never";

  async function kill() {
    const now = page;
    page = undefined;
    if (now === undefined) return;
    now.stop.abort();
    await world.close(now.app);
  }
  async function diesIf(moment: Moment) {
    if (killed !== moment) return;
    await kill();
    await new Promise<never>(() => {});
  }
  const read = async (): Promise<unknown> =>
    saved === undefined ? undefined : JSON.parse(saved);
  const hidden = (view: Account): Account => ({
    ...view,
    history: view.history.map((entry) =>
      orderOf(entry.message)?.action === "send" ||
      orderOf(entry.message) === undefined
        ? entry
        : { ...entry, message: null },
    ),
  });
  async function open() {
    const app = await world.open("payer", computer);
    const stop = new AbortController();
    const box = {
      read,
      write: async (_: string, value: unknown) => {
        await diesIf("before saving");
        saved = JSON.stringify(value);
        await diesIf("after saving");
      },
    };
    const umbra: Umbra = {
      ...app,
      account: async () => {
        const view = await app.account();
        return view === null ? null : hidden(view);
      },
      pay: async (quote, id, text) => {
        ordered.set(id, quote.order);
        return app.pay(quote, id, text);
      },
    };
    const room = { box, signal: stop.signal, address: me.wallet };
    page = { app, stop, list: openPayments(umbra, room, world.token) };
    return page;
  }

  async function press(list: List, order: Order, twice: boolean) {
    const offer = await list.ask(order);
    if (typeof offer === "string") return;
    // Whoever sees that it went through, or may have, doesn't pay again.
    const done = (list.state().payments ?? []).some(
      (one) => one.state === "paid" && same(one.order, order),
    );
    if (!mine(order) && (done || offer.unknown.length > 0)) return;
    await Promise.all([list.pay(offer), ...(twice ? [list.pay(offer)] : [])]);
  }

  async function truth() {
    await world.set({ behind: 0n });
    const eye = await world.open("payer", "eye");
    const view = await eye.account();
    await world.close(eye);
    await world.set({ behind });
    if (view === null) throw new Error("No account");
    return view;
  }
  /** What is saved right now, read the way the app reads it. */
  async function onDisk(): Promise<readonly Payment[]> {
    const { signal } = new AbortController();
    const box = { read, write: async () => {} };
    const silent = {
      ...first,
      account: async () => null,
      rules: async () => null,
    };
    const room = { box, signal, address: me.wallet };
    const list = openPayments(silent, room, world.token);
    await list.settle();
    const { payments } = list.state();
    if (payments === null) throw new Error("The saved list is damaged");
    return payments;
  }

  /** A second computer pays, but only while nothing is under way here. */
  async function payElsewhere(order: Order) {
    const { history } = await truth();
    const landed = new Set(history.map(({ message }) => numberOf(message)));
    for (const [id, one] of ordered) {
      if (!landed.has(id) && !over.has(id)) return;
      if (landed.has(id) && same(one, order)) return;
    }
    const tab = await world.open("payer", "second");
    const quote = await tab.quote(order);
    if (typeof quote !== "string") {
      const id = crypto.randomUUID();
      ordered.set(id, order);
      await world.next({ answer: "moved", lands: 1n });
      const { state } = await tab.pay(quote, id);
      if (state === "untouched") over.add(id);
    }
    await world.close(tab);
    await world.forget();
    // Until it shows here, this computer can't know about it.
    behind = 0n;
    await world.set({ behind });
    await page?.list.settle();
  }

  async function check() {
    const { history } = await truth();
    const landed = new Map<PaymentId, string>();
    for (const { message, transaction } of history) {
      const id = numberOf(message);
      if (id !== null && ordered.has(id)) landed.set(id, transaction);
    }
    const list = await onDisk();
    const claims = list.flatMap((one) =>
      one.state === "paid" ? [one.transaction] : [],
    );
    const wrong: string[] = [];
    if (new Set(claims).size !== claims.length) wrong.push("counted twice");
    for (const one of list) {
      const own = landed.get(one.id);
      if (one.state === "paid" && one.transaction !== own) {
        const [id] = [...landed].find(([, it]) => it === one.transaction) ?? [];
        const twin = id === undefined ? undefined : ordered.get(id);
        if (twin === undefined || !same(twin, one.order))
          wrong.push(`${one.order.action} paid by something else`);
      }
      if (one.state === "not-paid") over.add(one.id);
      if (
        one.state === "not-paid" &&
        own !== undefined &&
        !claims.includes(own)
      )
        wrong.push(`${one.order.action} landed, but says not paid`);
    }
    for (const order of orders) {
      const exactly = [...landed.keys()].filter((id) => {
        const it = ordered.get(id);
        return (
          it?.action === order.action &&
          it.action !== "merge" &&
          order.action !== "merge" &&
          it.to === order.to &&
          it.amount.raw === order.amount.raw
        );
      });
      if (!mine(order) && exactly.length > 1)
        wrong.push(`${order.action} went out ${exactly.length} times`);
    }
    expect(wrong).toEqual([]);
  }

  async function take(one: Step) {
    const { list } = page ?? (await open());
    switch (one.do) {
      case "press": {
        const order = pick(one.which);
        const most = longest[order.action];
        const { fate: next } = one;
        const late = next.lands !== null && next.lands > most;
        await world.next(late ? { ...next, lands: most } : next);
        ({ killed } = one);
        await world.during("proving", async () => diesIf("while preparing"));
        await world.during("sent", async () => diesIf("after sending"));
        await within(press(list, order, one.twice));
        if (killed === "after the answer") await kill();
        killed = "never";
        await world.forget();
        await charge(one.which % 3 === 0 ? 200000n : 150000n);
        break;
      }
      case "elsewhere":
        if (loses === "umbra") await payElsewhere(pick(one.which));
        break;
      case "wait":
        await world.wait(one.slots);
        break;
      case "lag":
        behind = one.slots;
        await world.set({ behind });
        break;
      case "settle":
        await within(list.settle());
        break;
      case "reopen":
        await kill();
        break;
      case "lose":
        await kill();
        if (loses === "list") saved = undefined;
        else computer += "+";
        break;
      case "copy":
        older = { saved };
        break;
      case "put back":
        if (older === undefined || loses === "umbra") break;
        await kill();
        ({ saved } = older);
        break;
    }
  }

  for (const one of steps) {
    await take(one);
    await check();
  }
  await world.wait(21_000n);
  await kill();
  behind = 0n;
  await world.set({ behind });
  const { list } = await open();
  for (let turn = 0; turn < 3; turn++) {
    await list.settle();
    await world.wait(6100n);
  }
  await check();
  const stuck = (list.state().payments ?? []).filter(
    (one) => one.state === "open" && one.order.action === "send",
  );
  // With the higher merge fee an unknown merge can look like a small send.
  const clear = settings.landBy === "before" && mergeFee === 150000n;
  if (clear && stuck.length > 0)
    throw new Error("A send with a last moment stayed open");
}

test("random presses, crashes and tabs never pay anyone else twice", async () => {
  await fc.assert(
    fc.property(
      fc.record({
        landBy: fc.constantFrom<Settings["landBy"][]>(
          "before",
          "with-answer",
          "never",
        ),
        picks: fc.constantFrom<Settings["picks"][]>("fresh", "largest"),
        keepsStopped: fc.boolean(),
      }),
      fc.array(fc.constantFrom(300000n, 600000n, 1_200000n), {
        minLength: 4,
        maxLength: 7,
      }),
      // One of the two memories can get lost, never both.
      fc.constantFrom("list", "umbra"),
      fc.constantFrom(150000n, 400000n),
      fc.array(step, { minLength: 2, maxLength: 10, size: "max" }),
      live,
    ),
    { numRuns: 10_000 },
  );
}, 120_000);
