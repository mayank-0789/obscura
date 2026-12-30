import { usdcUnits } from "@obscura/money";
import {
  type Account,
  type Entry,
  type Order,
  packMessage,
  type PaymentId,
  type Quote,
  type Result,
  type Rules,
  type Umbra,
} from "@obscura/umbra";
import { type Offer, openPayments } from "@obscura/umbra/payments";
import { afterEach, describe, expect, test, vi } from "vitest";
import { pretendUmbra, type Settings } from "./pretend-umbra.ts";

type List = ReturnType<typeof openPayments>;
type Kind = "deposit" | "send" | "withdraw" | "home" | "merge";
const kinds = ["deposit", "send", "withdraw", "home", "merge"] as const;
const others = ["deposit", "send", "withdraw"] as const;
const letGo = 6000n;
const other = "00000000-0000-4000-8000-000000000002";

afterEach(() => {
  vi.useRealTimers();
});

/** One person at one computer, with a pretend Umbra behind the list. */
async function desk(
  settings: Partial<Settings> = {},
  notes = [1_200000n, 1_200000n, 1_200000n, 1_200000n],
) {
  const world = pretendUmbra({ keepsStopped: true, ...settings });
  const me = await world.join("payer", { units: 100_000000n });
  const bob = await world.join("bob", { units: 0n });
  const eve = await world.join("eve", { units: 0n });
  const app = await world.open("payer");
  for (const tab of [app, await world.open("bob"), await world.open("eve")])
    await tab.register();
  for (const units of notes) await world.arrive("payer", { units });
  await world.wait(10n);

  const events: string[] = [];
  const shelf: {
    saved?: string;
    full: boolean;
    unreadable: boolean;
    stuck?: "read" | "write";
    /** One save that can't be stopped and is done after so many milliseconds. */
    slow?: number;
    /** Longest text that still fits. */
    room?: number;
    free?: Promise<void>;
    done?: () => void;
  } = {
    full: false,
    unreadable: false,
  };
  const see: {
    account: (view: Account) => Account | null;
    rules: (rules: Rules) => Rules | null;
    hangs?: "account" | "rules" | "quote" | undefined;
    quote?: (quote: Quote) => Quote;
    pay?: (id: PaymentId) => Promise<Result>;
  } = { account: (view) => view, rules: (rules) => rules };
  const sent: { id: PaymentId; order: Order; text: string | undefined }[] = [];

  const silence = async (what: typeof see.hangs) => {
    if (see.hangs === what) await new Promise<never>(() => {});
  };

  function enter(tab: Umbra = app, withBox = true) {
    const stop = new AbortController();
    const umbra: Umbra = {
      ...tab,
      account: async () => {
        events.push("account");
        await silence("account");
        const view = await tab.account();
        return view === null ? null : see.account(view);
      },
      rules: async () => {
        events.push("rules");
        await silence("rules");
        const rules = await tab.rules();
        return rules === null ? null : see.rules(rules);
      },
      quote: async (wanted) => {
        events.push("quote");
        await silence("quote");
        const quote = await tab.quote(wanted);
        return typeof quote === "string"
          ? quote
          : (see.quote?.(quote) ?? quote);
      },
      pay: async (quote, id, text) => {
        events.push("pay");
        sent.push({ id, order: quote.order, text });
        return see.pay?.(id) ?? tab.pay(quote, id, text);
      },
    };
    const { signal } = stop;
    const box = {
      read: async (name: string): Promise<unknown> => {
        events.push(`read ${name}`);
        if (shelf.stuck === "read") await new Promise<never>(() => {});
        if (shelf.unreadable) throw new Error("secret 50 to bob");
        return shelf.saved === undefined ? undefined : JSON.parse(shelf.saved);
      },
      write: async (name: string, value: unknown, limit = signal) => {
        events.push(`write ${name}`);
        if (shelf.stuck === "write") await shelf.free;
        const { slow } = shelf;
        delete shelf.slow;
        if (slow !== undefined)
          await new Promise((done) => {
            setTimeout(done, slow);
          });
        else limit.throwIfAborted();
        if (shelf.full) throw new Error("secret 50 to bob");
        const text = JSON.stringify(value);
        if (text.length > (shelf.room ?? Infinity)) throw new Error("full");
        shelf.saved = text;
        shelf.done?.();
      },
    };
    const room = {
      box: withBox ? box : undefined,
      signal,
      address: me.wallet,
    };
    return {
      list: openPayments(umbra, room, world.token),
      lock: () => {
        stop.abort();
      },
    };
  }

  function order(kind: Kind, raw = 1_000000n, who = bob): Order {
    const amount = usdcUnits(raw);
    if (kind === "merge") return { action: "merge" };
    if (kind === "home") return { action: "withdraw", amount, to: me.wallet };
    if (kind === "withdraw")
      return { action: "withdraw", amount, to: who.wallet };
    return { action: kind, amount, to: who.address };
  }
  const slot = async () => {
    const rules = await app.rules();
    if (rules === null) throw new Error("No rules");
    return rules.slot;
  };
  const truth = async () => {
    const view = await app.account();
    if (view === null) throw new Error("No account");
    return view;
  };
  return {
    world,
    me,
    bob,
    eve,
    app,
    events,
    shelf,
    see,
    sent,
    enter,
    order,
    slot,
    truth,
  };
}

async function offered(list: List, order: Order): Promise<Offer> {
  const offer = await list.ask(order);
  if (typeof offer === "string") throw new Error(`Refused: ${offer}`);
  return offer;
}
const pay = async (list: List, order: Order, text?: string) =>
  list.pay(await offered(list, order), text);
const states = (list: List) =>
  list.state().payments?.map((payment) => payment.state);
const only = (list: List) => {
  const [payment, ...rest] = list.state().payments ?? [];
  if (payment === undefined || rest.length > 0) throw new Error("Not one");
  return payment;
};
const lost = { answer: "none", lands: null } as const;

/** A payment that Umbra hasn't answered yet, on a clock the test moves. */
async function waiting(kind: Kind = "send") {
  const all = await desk();
  const { list, lock } = all.enter();
  const answer = Promise.withResolvers<Result>();
  all.see.pay = async () => answer.promise;
  const offer = await offered(list, all.order(kind));
  vi.useFakeTimers();
  const answered: unknown[] = [];
  const press = async () => {
    answered.push(await list.pay(offer));
  };
  void press();
  return { ...all, list, lock, answer, answered };
}
const nothingNew = {
  open: [],
  paid: [],
  unknown: [],
  held: false,
  behind: false,
  unsaved: false,
};

describe("paying", () => {
  test.each(kinds)(
    "a %s is written down before Umbra hears of it, once",
    async (kind) => {
      const { events, order, enter, sent } = await desk();
      const { list } = enter();
      const offer = await offered(list, order(kind));
      expect(offer).toMatchObject(nothingNew);
      events.length = 0;
      expect(await list.pay(offer)).toMatchObject({ state: "moved" });
      expect(events.filter((event) => /write|pay/.test(event))).toEqual([
        "write payments",
        "pay",
        "write payments",
      ]);
      expect(sent).toMatchObject([{ order: order(kind) }]);
      expect(only(list)).toMatchObject({
        id: sent[0]?.id,
        order: order(kind),
        state: "paid",
      });
    },
  );

  test("the text goes along with the payment", async () => {
    const { enter, order, sent } = await desk();
    await pay(enter().list, order("send"), "for lunch");
    expect(sent[0]?.text).toBe("for lunch");
  });

  test("two presses in the same moment pay once", async () => {
    const { enter, order, sent } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("send"));
    const both = [list.pay(offer), list.pay(offer)];
    expect(list.state().paying).toBe(true);
    expect(await list.ask(order("send", 2_000000n))).toBe("paying");
    expect(await Promise.all(both)).toMatchObject([
      { state: "moved" },
      "paying",
    ]);
    expect(sent).toHaveLength(1);
    expect(list.state().paying).toBe(false);
  });

  test("a payment that can't be written down isn't sent", async () => {
    const { enter, order, sent, shelf } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("send"));
    shelf.full = true;
    expect(await list.pay(offer)).toBe("unsaved");
    expect(list.state()).toMatchObject({ payments: [], unsaved: true });
    expect(await list.ask(order("send"))).toBe("unsaved");
    expect(sent).toEqual([]);
    shelf.full = false;
    expect(await pay(list, order("send"))).toMatchObject({ state: "moved" });
    expect(list.state().unsaved).toBe(false);
  });

  test("each result of the doorway changes the list as written", async () => {
    const results: [Result, string[], object][] = [
      [{ state: "untouched", reason: "declined" }, [], {}],
      [{ state: "pending", landBy: null }, ["open"], { landBy: null }],
      [{ state: "pending", landBy: 9000n }, ["open"], { landBy: 9000n }],
      [{ state: "unknown" }, ["open"], { landBy: null }],
      [{ state: "moved", transaction: "7" }, ["paid"], { transaction: "7" }],
    ];
    for (const [result, after, detail] of results) {
      const { enter, order, see } = await desk();
      const { list } = enter();
      see.pay = async () => result;
      expect(await pay(list, order("send"))).toEqual(result);
      expect(states(list)).toEqual(after);
      const again = enter().list;
      await again.settle();
      expect(states(again)).toEqual(after);
      expect(again.state().payments?.[0] ?? {}).toMatchObject(detail);
    }
  });

  test("the later one of two last moments counts", async () => {
    for (const [answer, kept] of [
      [1n, "quote"],
      [900_000n, "answer"],
    ] as const) {
      const { enter, order, see } = await desk({ landBy: "before" });
      const { list } = enter();
      see.pay = async () => ({ state: "pending", landBy: answer });
      const offer = await offered(list, order("send"));
      await list.pay(offer);
      expect(only(list).landBy).toBe(
        kept === "quote" ? offer.quote.landBy : answer,
      );
    }
  });

  test("after two minutes without an answer the payment stays open", async () => {
    const { list, answered, answer } = await waiting();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(answered).toEqual([]);
    expect(list.state().paying).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(answered).toEqual([{ state: "unknown" }]);
    expect(list.state().paying).toBe(false);
    expect(states(list)).toEqual(["open"]);
    answer.resolve({ state: "unknown" });
    await vi.advanceTimersByTimeAsync(1);
    expect(states(list)).toEqual(["open"]);
  });

  test.each<[Result, object[]]>([
    [{ state: "untouched", reason: "quote-expired" }, []],
    [{ state: "pending", landBy: 9000n }, [{ state: "open", landBy: 9000n }]],
    [
      { state: "moved", transaction: "late" },
      [{ state: "paid", transaction: "late" }],
    ],
  ])("a late answer still counts: %o", async (result, after) => {
    const { list, enter, answer } = await waiting();
    await vi.advanceTimersByTimeAsync(120_000);
    answer.resolve(result);
    await vi.advanceTimersByTimeAsync(1);
    expect(list.state().payments).toMatchObject(after);
    const again = enter().list;
    await again.settle();
    expect(again.state().payments).toHaveLength(after.length);
  });

  test("a late answer never reopens a payment or counts a landing twice", async () => {
    const { list, order, answer, see } = await waiting("home");
    await vi.advanceTimersByTimeAsync(120_000);
    see.pay = async () => ({ state: "moved", transaction: "one" });
    await pay(list, order("home"));
    answer.resolve({ state: "moved", transaction: "one" });
    await vi.advanceTimersByTimeAsync(1);
    expect(states(list)).toEqual(["open", "paid"]);
  });

  test("a late answer doesn't touch a payment that is closed", async () => {
    const { list, app, order, sent, answer } = await waiting();
    await vi.advanceTimersByTimeAsync(120_000);
    const quote = await app.quote(order("send"));
    const [first] = sent;
    if (typeof quote === "string" || first === undefined)
      throw new Error("Nothing to land");
    await app.pay(quote, first.id);
    await list.settle();
    expect(states(list)).toEqual(["paid"]);
    answer.resolve({ state: "untouched", reason: "declined" });
    await vi.advanceTimersByTimeAsync(1);
    expect(states(list)).toEqual(["paid"]);
  });

  test("a late answer to a locked room changes nothing", async () => {
    const { lock, answer, shelf } = await waiting();
    await vi.advanceTimersByTimeAsync(120_000);
    const { saved } = shelf;
    lock();
    answer.resolve({ state: "untouched", reason: "quote-expired" });
    await vi.advanceTimersByTimeAsync(1);
    expect(shelf.saved).toBe(saved);
  });

  test("an answer in time stops the clock", async () => {
    const { enter, order } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("send"));
    vi.useFakeTimers();
    await list.pay(offer);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("the terms are checked once more right before paying", async () => {
    const cases: [(rules: Rules) => Rules | null, string][] = [
      [() => null, "unavailable"],
      [(rules) => ({ ...rules, slot: rules.slot + 100_000n }), "quote-expired"],
      [
        (rules) => ({
          ...rules,
          send: { ...rules.send, relayerFee: usdcUnits(1n) },
        }),
        "terms-changed",
      ],
    ];
    for (const [change, reason] of cases) {
      const { enter, order, see, sent, shelf } = await desk();
      const { list } = enter();
      const offer = await offered(list, order("send"));
      let asked = 0;
      see.rules = (rules) => (++asked > 1 ? change(rules) : rules);
      expect(await list.pay(offer)).toEqual({ state: "untouched", reason });
      expect(sent).toEqual([]);
      expect(shelf.saved).toBeUndefined();
    }
  });

  test("a quote for something else than was asked is never paid", async () => {
    const { enter, order, see, sent, eve } = await desk();
    const { list } = enter();
    for (const change of [
      order("send", 1_000001n),
      order("send", 1_000000n, eve),
      order("withdraw"),
    ]) {
      see.quote = (quote) => ({ ...quote, order: change });
      expect(await pay(list, order("send"))).not.toMatchObject({
        state: "moved",
      });
    }
    expect(sent).toEqual([]);
  });

  test("only the order itself is saved, and later changes to it don't count", async () => {
    const { enter, order, shelf, sent, eve } = await desk();
    const { list } = enter();
    const wanted = { ...order("send"), label: "for lunch" };
    const offer = await offered(list, wanted);
    Object.assign(wanted, { to: eve.address });
    expect(await list.pay(offer)).toMatchObject({ state: "moved" });
    expect(sent).toMatchObject([{ order: order("send") }]);
    expect(shelf.saved).not.toContain("lunch");
    const again = enter().list;
    await again.settle();
    expect(only(again).order).toEqual(order("send"));
  });

  test("an Umbra that breaks its word and rejects leaves the payment open", async () => {
    const { enter, order, see } = await desk();
    const { list } = enter();
    see.pay = async () => {
      throw new Error("secret 50 to bob");
    };
    expect(await pay(list, order("send"))).toEqual({ state: "unknown" });
    expect(states(list)).toEqual(["open"]);
  });

  test("a rejection after two minutes goes nowhere", async () => {
    const { list, answer } = await waiting();
    await vi.advanceTimersByTimeAsync(120_000);
    answer.reject(new Error("secret 50 to bob"));
    await vi.advanceTimersByTimeAsync(1);
    expect(states(list)).toEqual(["open"]);
  });

  test("a screen that breaks doesn't stop a payment, or the other screens", async () => {
    const { enter, order } = await desk();
    const { list } = enter();
    const heard: boolean[] = [];
    list.subscribe(() => {
      throw new Error("broken screen");
    });
    list.subscribe(() => {
      heard.push(list.state().paying);
    });
    expect(await pay(list, order("send"))).toMatchObject({ state: "moved" });
    expect(list.state().paying).toBe(false);
    expect(heard).toContain(true);
    expect(heard.at(-1)).toBe(false);
  });

  test.each([
    ["account", "behind", 10_000],
    ["rules", "behind", 10_000],
    ["quote", "unavailable", 10_000],
  ] as const)(
    "an Umbra whose %s never answers counts as silent after ten seconds",
    async (hangs, answer, after) => {
      const { enter, order, see } = await desk();
      const { list } = enter();
      see.hangs = hangs;
      vi.useFakeTimers();
      const answers: unknown[] = [];
      const press = async () => {
        answers.push(await list.ask(order("send")));
      };
      void press();
      await vi.advanceTimersByTimeAsync(after - 1);
      expect(answers).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(answers).toEqual([answer]);
      see.hangs = undefined;
      expect(await pay(list, order("home"))).toMatchObject({ state: "moved" });
    },
  );

  test("checking again and again while Umbra hangs doesn't hold up the way out", async () => {
    const { enter, order, see, events } = await desk();
    const { list } = enter();
    see.hangs = "account";
    vi.useFakeTimers();
    for (let check = 0; check < 60; check++) {
      void list.settle();
      await vi.advanceTimersByTimeAsync(1000);
    }
    const answers: unknown[] = [];
    const press = async () => {
      answers.push(await offered(list, order("home")));
    };
    void press();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(answers).toMatchObject([{ behind: true }]);
    expect(events.filter((event) => event === "account").length).toBeLessThan(
      12,
    );
  });

  test("a yes to the way out waits for one check at most, however many are queued", async () => {
    const { enter, order, see } = await desk();
    const { list } = enter();
    see.hangs = "account";
    vi.useFakeTimers();
    const answers: unknown[] = [];
    const press = async () => {
      const offer = await offered(list, order("home"));
      void list.settle();
      await vi.advanceTimersByTimeAsync(1000);
      void list.settle();
      answers.push(await list.pay(offer));
    };
    void press();
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(answers).toMatchObject([{ state: "moved" }]);
  });

  test("a history that fails every other time doesn't keep the way out asking forever", async () => {
    const { enter, order, see, sent } = await desk();
    const { list } = enter();
    let reads = 0;
    see.account = (view) => (++reads % 2 === 0 ? null : view);
    const answers: unknown[] = [];
    for (let round = 0; round < 3 && sent.length === 0; round++)
      answers.push(await pay(list, order("home")));
    expect(answers).toMatchObject(["changed", { state: "moved" }]);
    see.account = (view) => view;
    await list.settle();
    expect((await offered(list, order("home"))).behind).toBe(false);
  });

  test("checks in the same moment read Umbra once", async () => {
    const { enter, events } = await desk();
    const { list } = enter();
    await Promise.all([list.settle(), list.settle(), list.settle()]);
    expect(events).toEqual(["read payments", "account", "rules"]);
    await list.settle();
    expect(events.slice(3)).toEqual(["account", "rules"]);
  });

  test("rules that never come right before paying count as unavailable", async () => {
    const { enter, order, see, sent } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("send"));
    see.rules = (rules) => {
      see.hangs = "rules";
      return rules;
    };
    vi.useFakeTimers();
    const answers: unknown[] = [];
    const press = async () => {
      answers.push(await list.pay(offer));
    };
    void press();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(answers).toEqual([{ state: "untouched", reason: "unavailable" }]);
    expect(sent).toEqual([]);
  });

  test("a last moment from before the payment is ignored, and the list stays readable", async () => {
    const { enter, order, see } = await desk();
    const { list } = enter();
    see.pay = async () => ({ state: "pending", landBy: 1n });
    await pay(list, order("send"));
    expect(only(list)).toMatchObject({ state: "open", landBy: null });
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual(["open"]);
  });

  test("an offer changed after it was made still pays what was asked", async () => {
    const { enter, order, sent, eve } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("send"));
    Object.assign(offer.quote.order, { to: eve.address });
    Object.assign(offer.quote, { leaves: usdcUnits(5n) });
    expect(await list.pay(offer)).toMatchObject({ state: "moved" });
    expect(sent).toMatchObject([{ order: order("send") }]);
  });

  test("of several troubles, the one that lasts longest is named", async () => {
    const { enter, order, see, shelf, world, app } = await desk();
    await world.next(lost);
    const quote = await app.quote(order("send"));
    if (typeof quote === "string") throw new Error(quote);
    await app.pay(quote, other);
    const { list } = enter();
    expect(await list.ask(order("send"))).toBe("held");
    see.account = () => null;
    expect(await list.ask(order("send"))).toBe("behind");
    shelf.saved = "{}";
    expect(await enter().list.ask(order("send"))).toBe("unsaved");
  });

  test.each([false, true])(
    "a last moment one slot before sending is ignored, and the slot itself counts, late or not: %s",
    async (late) => {
      for (const early of [1n, 0n]) {
        const { enter, order, see, world, slot } = await desk();
        const { list } = enter();
        await list.settle();
        await world.wait(1n);
        await world.set({ behind: 1n });
        const landBy = (await slot()) - early;
        const answer = Promise.withResolvers<Result>();
        see.pay = async () => answer.promise;
        const offer = await offered(list, order("deposit"));
        vi.useFakeTimers();
        const paying = list.pay(offer);
        if (late) await vi.advanceTimersByTimeAsync(120_000);
        answer.resolve({ state: "pending", landBy });
        await vi.advanceTimersByTimeAsync(1);
        await paying;
        vi.useRealTimers();
        expect(only(list).landBy).toBe(early === 1n ? null : landBy);
      }
    },
  );

  test("a last moment only ever moves later", async () => {
    for (const later of [-1n, 1n]) {
      const { enter, order, see } = await desk({ landBy: "before" });
      const { list } = enter();
      const offer = await offered(list, order("deposit"));
      const quoted = offer.quote.landBy;
      if (quoted === null) throw new Error("no last moment");
      const landBy = quoted + later;
      see.pay = async () => ({ state: "pending", landBy });
      await list.pay(offer);
      expect(only(list).landBy).toBe(later > 0n ? landBy : quoted);
    }
  });

  test("an offer is good for one payment", async () => {
    const { enter, order, see, sent } = await desk();
    const { list } = enter();
    const [one, two] = [
      await offered(list, order("send")),
      await offered(list, order("send")),
    ];
    see.pay = async () => ({ state: "untouched", reason: "declined" });
    await list.pay(one);
    expect(await list.pay(one)).toBe("changed");
    expect(await list.pay({ ...two })).toBe("changed");
    delete see.pay;
    expect(await list.pay(two)).toMatchObject({ state: "moved" });
    expect(sent).toHaveLength(2);
  });

  test("a second offer from before the first was paid asks again", async () => {
    const { enter, order, sent } = await desk();
    const { list } = enter();
    const one = await offered(list, order("send"));
    const two = await offered(list, order("send"));
    await list.pay(one);
    expect(await list.pay(two)).toBe("changed");
    expect(sent).toHaveLength(1);
    const three = await offered(list, order("send"));
    expect(three).toMatchObject({ ...nothingNew, paid: [only(list)] });
    expect(await list.pay(three)).toMatchObject({ state: "moved" });
  });

  test("what blocks a payment after the yes is named", async () => {
    const { enter, order, see, sent } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("send"));
    see.account = () => null;
    expect(await list.pay(offer)).toBe("behind");
    expect(sent).toEqual([]);
  });

  test("Umbra's refusals reach the asker", async () => {
    const { enter, order, world } = await desk();
    const { list } = enter();
    expect(await list.ask(order("send", 90_000000n))).toBe("not-enough");
    await world.set({ paused: ["send"] });
    expect(await list.ask(order("send"))).toBe("paused");
  });
});

describe("what's open", () => {
  test.each(others)(
    "the same %s is refused while one is open, another isn't",
    async (kind) => {
      const { enter, order, world, sent, eve } = await desk();
      const { list } = enter();
      await world.next(lost);
      expect(await pay(list, order(kind))).toEqual({ state: "unknown" });
      expect(await list.ask(order(kind))).toBe("open");
      expect(await list.ask(order(kind, 1_000001n))).toMatchObject(nothingNew);
      const elsewhere = await list.ask(order(kind, 1_000000n, eve));
      expect(typeof elsewhere === "string" ? elsewhere : "offered").toBe(
        kind === "deposit" ? "open" : "offered",
      );
      expect(sent).toHaveLength(1);
    },
  );

  test.each(["home", "merge"] as const)(
    "the same %s is offered again, and names the open one",
    async (kind) => {
      const { enter, order, world, sent } = await desk({}, [
        1_200000n,
        1_200000n,
        1_200000n,
        1_200000n,
        1_200000n,
        1_200000n,
      ]);
      const { list } = enter();
      await world.next(lost);
      await pay(list, order(kind));
      const offer = await offered(list, order(kind));
      expect(offer).toMatchObject({ ...nothingNew, open: [only(list)] });
      expect(await list.pay(offer)).toMatchObject({ state: "moved" });
      expect(sent).toHaveLength(2);
    },
  );

  test("only the wallet that signed is the way out", async () => {
    const { enter, order, world, me } = await desk();
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("withdraw"));
    expect(await list.ask(order("withdraw"))).toBe("open");
    await world.set({ unreachable: true });
    for (const to of [me.wallet + "x", me.address, ""])
      expect(
        await list.ask({ action: "withdraw", amount: usdcUnits(1n), to }),
      ).toBe("behind");
    for (const action of ["send", "deposit"] as const)
      expect(
        await list.ask({ action, amount: usdcUnits(1n), to: me.wallet }),
      ).toBe("behind");
  });

  test("a payment that became open after the yes asks again", async () => {
    const { enter, order, world, sent } = await desk({}, [
      1_200000n,
      1_200000n,
      1_200000n,
    ]);
    const { list } = enter();
    const early = await offered(list, order("home"));
    await world.next(lost);
    await list.pay(early);
    expect(await list.pay(early)).toBe("changed");
    expect(sent).toHaveLength(1);
    const now = await offered(list, order("home"));
    const later = await offered(list, order("home"));
    expect(now.open).toHaveLength(1);
    await world.next(lost);
    await list.pay(now);
    expect(await list.pay(later)).toBe("changed");
    expect(sent).toHaveLength(2);
  });

  test("a payment that became paid after the yes asks again", async () => {
    const { enter, order, world, sent } = await desk();
    const { list } = enter();
    const early = await offered(list, order("send"));
    await world.next({ answer: "none", lands: 5n });
    await list.pay(early);
    await world.wait(5n);
    expect(await list.pay(early)).toBe("changed");
    expect(states(list)).toEqual(["paid"]);
    expect(sent).toHaveLength(1);
  });
});

describe("settling", () => {
  test("opening and settling never call pay", async () => {
    const { enter, order, world, events } = await desk();
    const { list } = enter();
    await world.next({ answer: "none", lands: 5n });
    await pay(list, order("send"));
    events.length = 0;
    for (const slots of [0n, 5n, 5000n, 30_000n]) {
      await world.wait(slots);
      await list.settle();
      const again = enter().list;
      await again.settle();
      await again.settle();
    }
    expect(events).not.toContain("pay");
    expect(events).not.toContain("quote");
  });

  test.each(kinds)(
    "a lost answer to a %s that landed is found",
    async (kind) => {
      for (const messages of ["sends", "all"] as const) {
        const { enter, order, world, truth } = await desk({ messages });
        const { list } = enter();
        await world.next({ answer: "none", lands: 5n });
        await pay(list, order(kind));
        await world.wait(4n);
        await list.settle();
        expect(states(list)).toEqual(["open"]);
        await world.wait(1n);
        await list.settle();
        expect(only(list)).toMatchObject({
          state: "paid",
          transaction: (await truth()).history[0]?.transaction,
        });
      }
    },
  );

  test.each(kinds)(
    "a %s stays open until history reaches its last moment",
    async (kind) => {
      const { enter, order, world, slot } = await desk({ landBy: "before" });
      const { list } = enter();
      await world.next(lost);
      await pay(list, order(kind));
      const { landBy } = only(list);
      if (landBy === null) throw new Error("No last moment");
      await world.wait(landBy - (await slot()) + 50n);
      await world.set({ behind: 51n });
      await list.settle();
      expect(states(list)).toEqual(["open"]);
      await world.set({ behind: 50n });
      await list.settle();
      expect(states(list)).toEqual(["not-paid"]);
    },
  );

  test.each(["deposit", "send"] as const)(
    "a %s that Umbra let go closes 6,000 slots later",
    async (kind) => {
      const { enter, order, world, see } = await desk();
      const { list } = enter();
      await world.next(lost);
      await pay(list, order(kind));
      see.account = (view) => ({
        ...view,
        payments: view.payments.map((one) => ({ ...one, held: false })),
      });
      await list.settle();
      await world.wait(letGo - 1n);
      await list.settle();
      expect(states(list)).toEqual(["open"]);
      await world.wait(1n);
      await list.settle();
      expect(states(list)).toEqual(["not-paid"]);
    },
  );

  test.each(["withdraw", "home", "merge"] as const)(
    "a %s that Umbra let go stays open, and can still arrive",
    async (kind) => {
      const { enter, order, world, see } = await desk();
      const { list } = enter();
      await world.next({ answer: "none", lands: letGo + 500n });
      await pay(list, order(kind));
      see.account = (view) => ({
        ...view,
        payments: view.payments.map((one) => ({ ...one, held: false })),
      });
      await list.settle();
      await world.wait(letGo + 499n);
      await list.settle();
      expect(only(list)).toMatchObject({ state: "open", landBy: null });
      await world.wait(1n);
      await list.settle();
      expect(states(list)).toEqual(["paid"]);
    },
  );

  test("a payment that's missing at Umbra isn't let go", async () => {
    const { enter, order, world, see } = await desk();
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("send"));
    see.account = (view) => ({ ...view, payments: [] });
    await list.settle();
    await world.wait(50_000n);
    await list.settle();
    expect(only(list)).toMatchObject({ state: "open", landBy: null });
  });

  test.each(["send", "withdraw", "merge"] as const)(
    "a %s can't arrive once one of its notes went elsewhere",
    async (kind) => {
      const { enter, order, world, see, slot } = await desk({}, [
        600000n,
        600000n,
        600000n,
        600000n,
      ]);
      const { list } = enter();
      await world.next(lost);
      await pay(list, order(kind));
      await list.settle();
      const { notes } = only(list);
      expect(notes?.length).toBeGreaterThan(1);
      const now = await slot();
      see.account = (view) => {
        const spent = view.notes.filter(({ id }) => id === notes?.[1]);
        return {
          ...view,
          history: [{ ...landing, slot: now, spent }, ...view.history],
        };
      };
      await list.settle();
      expect(states(list)).toEqual(["not-paid"]);
    },
  );

  test("history that's behind or silent changes nothing", async () => {
    const { enter, order, world, see } = await desk({ landBy: "before" });
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("send"));
    await world.wait(50_000n);
    const before = list.state().payments;
    const { account, rules } = see;
    for (const silent of [{ account: () => null }, { rules: () => null }]) {
      Object.assign(see, silent);
      await list.settle();
      expect(list.state()).toMatchObject({ payments: before, behind: true });
      expect(await list.ask(order("send", 2_000000n))).toBe("behind");
      Object.assign(see, { account, rules });
    }
    await world.set({ behind: 20_000n });
    const again = enter().list;
    await again.settle();
    expect(again.state()).toMatchObject({ payments: before, behind: true });
    await world.set({ behind: 0n });
    await again.settle();
    expect(again.state().behind).toBe(false);
    expect(states(again)).toEqual(["not-paid"]);
  });

  test("history may never go back", async () => {
    const { enter, world } = await desk();
    const { list } = enter();
    await list.settle();
    await world.wait(100n);
    await list.settle();
    await world.set({ behind: 1n });
    await list.settle();
    expect(list.state().behind).toBe(true);
    await world.wait(1n);
    await list.settle();
    expect(list.state().behind).toBe(false);
  });

  test("after an untouched payment only newer history counts", async () => {
    const { enter, order, world, see } = await desk();
    const { list } = enter();
    await list.settle();
    see.pay = async () => {
      await world.wait(40n);
      return { state: "untouched", reason: "note-used" };
    };
    await pay(list, order("send"));
    await world.set({ behind: 1n });
    expect(await list.ask(order("send"))).toBe("behind");
    await world.set({ behind: 0n });
    expect(await list.ask(order("send"))).toMatchObject(nothingNew);
  });

  test("nothing is settled while a payment waits for its answer", async () => {
    const { enter, order, see, events } = await desk();
    const { list } = enter();
    const answer = Promise.withResolvers<Result>();
    const called = Promise.withResolvers<void>();
    see.pay = async () => {
      called.resolve();
      return answer.promise;
    };
    const paying = pay(list, order("home"));
    await called.promise;
    events.length = 0;
    await list.settle();
    expect(events).toEqual([]);
    answer.resolve({ state: "unknown" });
    await paying;
    await list.settle();
    expect(events).toContain("account");
  });

  test("what the list learned counts at once, and is saved as soon as that works", async () => {
    const { enter, order, world, shelf } = await desk();
    const { list } = enter();
    await world.next({ answer: "none", lands: 1n });
    await pay(list, order("send"));
    await world.wait(1n);
    const { saved } = shelf;
    shelf.full = true;
    await list.settle();
    expect(states(list)).toEqual(["paid"]);
    expect(list.state().unsaved).toBe(true);
    expect(shelf.saved).toBe(saved);
    shelf.full = false;
    await list.settle();
    expect(list.state().unsaved).toBe(false);
    expect(shelf.saved).toContain('"paid"');
  });

  test("two tries on one note stay consistent while saving fails", async () => {
    const { enter, order, world, shelf, app } = await desk({}, [1_200000n]);
    const first = enter();
    await world.during("proving", async () => {
      first.lock();
      await world.close(app);
    });
    await pay(first.list, order("home"));
    const tab = await world.open("payer");
    const { list } = enter(tab);
    await list.settle();
    shelf.room = (shelf.saved?.length ?? 0) + 10;
    await pay(list, order("home"));
    await world.next({ answer: "pending", lands: 1n });
    const offer = await offered(list, order("home"));
    expect(offer).toMatchObject({ unsaved: true, open: [{}] });
    await list.pay(offer);
    await list.settle();
    await world.wait(1n);
    await list.settle();
    expect(states(list)).toEqual(["paid", "not-paid"]);
    delete shelf.room;
    await list.settle();
    const again = enter(tab).list;
    await again.settle();
    expect(states(again)).toEqual(["paid", "not-paid"]);
  });

  test("settling again without news writes nothing", async () => {
    const { enter, order, world, events } = await desk();
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("send"));
    await list.settle();
    events.length = 0;
    await list.settle();
    expect(events).toEqual(["account", "rules"]);
  });

  test("a deposit that Umbra doesn't list any more is found once its last moment is covered", async () => {
    const { enter, order, world, see } = await desk({ landBy: "before" });
    const { list } = enter();
    await world.next({ answer: "none", lands: 5n });
    await pay(list, order("deposit"));
    see.account = (view) => ({ ...view, payments: [] });
    await world.wait(5n);
    await list.settle();
    expect(states(list)).toEqual(["open"]);
    await world.wait(2000n);
    await list.settle();
    expect(states(list)).toEqual(["paid"]);
  });

  test("whoever listens hears of every change, until they stop", async () => {
    const { enter, order } = await desk();
    const { list } = enter();
    const heard: (string[] | undefined)[] = [];
    const stop = list.subscribe(() => {
      heard.push(states(list));
    });
    await pay(list, order("send"));
    expect(heard).toContainEqual(["open"]);
    expect(heard.at(-1)).toEqual(["paid"]);
    stop();
    heard.length = 0;
    await pay(list, order("send", 1_100000n));
    expect(heard).toEqual([]);
  });

  test("only a payment that can't arrive can be forgotten", async () => {
    const { enter, order, world } = await desk({ landBy: "before" });
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("send"));
    await pay(list, order("withdraw"));
    const ids = list.state().payments?.map(({ id }) => id) ?? [];
    for (const id of ids) await list.dismiss(id);
    expect(states(list)).toEqual(["open", "paid"]);
    await world.wait(50_000n);
    await list.settle();
    expect(states(list)).toEqual(["not-paid", "paid"]);
    for (const id of ids) await list.dismiss(id);
    expect(states(list)).toEqual(["paid"]);
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual(["paid"]);
  });
});

const landing: Entry = {
  transaction: "a-landing",
  slot: 0n,
  spent: [],
  received: [],
  public: null,
  message: null,
  payer: null,
};

const number = (id: string) => {
  const bytes = packMessage(id, "hello");
  if (typeof bytes === "string") throw new Error(bytes);
  return bytes;
};

/** One open payment, whose real landing the test shows in changed forms. */
async function open(kind: Kind, settings: Partial<Settings> = {}) {
  const all = await desk({ landBy: "never", ...settings }, [
    600000n,
    600000n,
    600000n,
    600000n,
  ]);
  const { list } = all.enter();
  await all.world.next({ answer: "none", lands: 5n });
  await pay(list, all.order(kind));
  await list.settle();
  const payment = only(list);
  await all.world.wait(5n);
  const [real] = (await all.truth()).history;
  if (real === undefined) throw new Error("Nothing landed");
  const shown = async (...entries: Partial<Entry>[]) => {
    all.see.account = (view) => ({
      ...view,
      payments: [{ id: payment.id, notes: payment.notes ?? [], held: false }],
      history: [
        ...entries.map((entry, index) => ({
          ...real,
          transaction: `shown ${index}`,
          ...entry,
        })),
        ...view.history.slice(1),
      ],
    });
    const { shelf, enter } = all;
    const before = shelf.saved;
    const fresh = enter().list;
    await fresh.settle();
    const state = fresh.state().payments?.[0];
    if (before !== undefined) shelf.saved = before;
    return state?.state === "paid" ? state.transaction : state?.state;
  };
  return { ...all, list, payment, real, shown };
}

describe("what counts as arrived", () => {
  const extra = {
    id: "extra",
    owner: "",
    network: "devnet",
    token: "usdc",
    zone: 0,
    units: 1n,
    opens: 0n,
    closes: null,
  };

  test("a send counts by its number alone", async () => {
    const { shown, payment, real } = await open("send");
    expect(await shown({})).toBe("shown 0");
    expect(await shown({ message: number(payment.id) })).toBe("shown 0");
    expect(await shown({ slot: 1n, spent: [extra] })).toBe("shown 0");
    expect(await shown({ message: number(other), spent: [extra] })).toBe(
      "open",
    );
    expect(await shown({ message: null, spent: [extra] })).toBe("open");
    expect(await shown({ ...real, spent: [] })).toBe("open");
    const fees = payment.leaves.raw - payment.arrives.raw;
    const [note] = real.spent;
    if (note === undefined) throw new Error("No note");
    const rest = real.spent.reduce((sum, { units }) => sum + units, -fees);
    const received = [{ ...note, id: "change", units: rest }];
    expect(await shown({ message: null, received })).toBe("not-paid");
    expect(await shown({ message: null })).toBe("open");
  });

  test.each(["withdraw", "home", "merge"] as const)(
    "a %s counts by exactly its notes, and by what left and where it went",
    async (kind) => {
      const { shown, real, eve, payment } = await open(kind);
      expect(await shown({})).toBe("shown 0");
      const { spent, received } = real;
      expect(await shown({ spent: spent.toReversed() })).toBe("shown 0");
      const strange = spent.map((note, index) => ({
        ...note,
        id: `s${index}`,
      }));
      expect(await shown({ spent: strange })).toBe("open");
      expect(await shown({ message: number(other) })).toBe("not-paid");
      expect(await shown({ slot: payment.since })).toBe("open");
      const nothing = { ...extra, units: 0n };
      expect(await shown({ spent: [...spent, nothing] })).toBe("open");
      const total = spent.reduce((sum, { units }) => sum + units, 0n);
      const whole = spent
        .slice(0, 1)
        .map((note) => ({ ...note, units: total }));
      expect(await shown({ spent: whole })).toBe("open");
      for (const units of [1n, -1n]) {
        const [first, ...rest] = received;
        const [largest, ...notes] = spent;
        if (largest === undefined) throw new Error("No notes");
        expect(
          await shown(
            first === undefined
              ? {
                  spent: [
                    { ...largest, units: largest.units + units },
                    ...notes,
                  ],
                }
              : {
                  received: [{ ...first, units: first.units + units }, ...rest],
                },
          ),
        ).toBe("not-paid");
      }
      const { public: out } = real;
      const elsewhere = {
        direction: "out",
        wallet: eve.wallet,
        token: "usdc",
        units: payment.arrives.raw,
      } as const;
      expect(await shown({ public: elsewhere })).toBe("not-paid");
      if (out === null) return;
      for (const change of [
        { wallet: eve.wallet },
        { units: out.units + 1n },
        { units: out.units - 1n },
        { direction: "in" as const },
        { token: "another" },
      ])
        expect(await shown({ public: { ...out, ...change } })).toBe("not-paid");
      expect(await shown({ public: null })).toBe("not-paid");
    },
  );

  test("a deposit counts by wallet and amount, after it was written and up to its last moment", async () => {
    const { shown, payment, real, eve } = await open("deposit");
    const { public: come } = real;
    if (come === null) throw new Error("Not public");
    expect(await shown({})).toBe("shown 0");
    expect(await shown({ slot: payment.since })).toBe("open");
    expect(await shown({ slot: payment.since + 1n })).toBe("shown 0");
    expect(await shown({ slot: 3n }, { slot: payment.since + 1n }, {})).toBe(
      "shown 2",
    );
    for (const change of [
      { wallet: eve.wallet },
      { units: come.units + 1n },
      { units: come.units - 1n },
      { direction: "out" as const },
      { token: "another" },
    ])
      expect(await shown({ public: { ...come, ...change } })).toBe("open");
    expect(await shown({ message: number(other) })).toBe("open");
    expect(await shown({ message: number(payment.id) })).toBe("shown 0");
  });

  test.each(["withdraw", "home", "merge"] as const)(
    "a %s that arrives on its own notes after the last moment Umbra named isn't called not paid",
    async (kind) => {
      const { enter, order, world, see } = await desk({ landBy: "before" });
      const { list } = enter();
      await world.next({ answer: "none", lands: 5n });
      await pay(list, order(kind));
      await list.settle();
      const { landBy } = only(list);
      if (landBy === null) throw new Error("No last moment");
      await world.wait(landBy);
      see.account = (view) => ({
        ...view,
        history: view.history.map((entry, index) =>
          index === 0 ? { ...entry, slot: landBy + 1n } : entry,
        ),
      });
      await list.settle();
      expect(states(list)).toEqual(["open"]);
    },
  );

  test("a deposit that lands in the very slot it was started in is found", async () => {
    const { enter, order, world, see, slot } = await desk({ landBy: "before" });
    const { list } = enter();
    await list.settle();
    await world.wait(1n);
    await world.set({ behind: 1n });
    const start = await slot();
    await world.next({ answer: "none", lands: 1n });
    await pay(list, order("deposit"));
    see.account = (view) => ({
      ...view,
      history: view.history.map((entry) =>
        entry.slot === start + 1n ? { ...entry, slot: start } : entry,
      ),
    });
    await world.wait(50_000n);
    await list.settle();
    expect(states(list)).toEqual(["paid"]);
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual(["paid"]);
  });

  test("an equal deposit from elsewhere counts from the slot of sending, if the history hadn't shown it", async () => {
    // How far the history lags, where the other one lands, and what follows.
    for (const [behind, before, state] of [
      [2n, 1n, "not-paid"],
      [2n, 0n, "paid"],
      [0n, 0n, "not-paid"],
    ] as const) {
      const { enter, order, world, see, slot, me } = await desk({
        landBy: "before",
      });
      const { list } = enter();
      await list.settle();
      await world.wait(2n);
      await world.set({ behind });
      const start = await slot();
      const come = {
        direction: "in",
        wallet: me.wallet,
        token: "usdc",
        units: 1_000000n,
      } as const;
      const elsewhere = { ...landing, slot: start - before, public: come };
      see.account = (view) => ({
        ...view,
        payments: [],
        history: [
          ...(view.through >= elsewhere.slot ? [elsewhere] : []),
          ...view.history,
        ],
      });
      await world.next(lost);
      await pay(list, order("deposit"));
      await world.set({ behind: 0n });
      await world.wait(50_000n);
      await list.settle();
      expect([behind, before, ...(states(list) ?? [])]).toEqual([
        behind,
        before,
        state,
      ]);
    }
  });

  test("on the way out with a silent history, an older equal withdrawal casts no doubt", async () => {
    const { enter, order, world, see, app } = await desk({ landBy: "before" });
    const quote = await app.quote(order("home"));
    if (typeof quote === "string") throw new Error(quote);
    await app.pay(quote, other);
    await world.wait(10n);
    const { list } = enter();
    see.account = () => null;
    await world.next(lost);
    const offer = await offered(list, order("home"));
    expect(offer.behind).toBe(true);
    expect(await list.pay(offer)).toEqual({ state: "unknown" });
    see.account = (view) => ({ ...view, payments: [] });
    await world.wait(50_000n);
    await list.settle();
    expect(states(list)).toEqual(["not-paid"]);
  });

  test("an equal payment from before the list was lost isn't this one", async () => {
    for (const kind of ["deposit", "withdraw"] as const) {
      const { enter, order, world, shelf, see } = await desk({
        landBy: "before",
      });
      await pay(enter().list, order(kind));
      delete shelf.saved;
      const { list } = enter();
      await world.next(lost);
      const offer = await offered(list, order(kind));
      expect(offer.unknown).toHaveLength(1);
      expect(await list.pay(offer)).toEqual({ state: "unknown" });
      see.account = (view) => ({ ...view, payments: [] });
      await world.wait(50_000n);
      await list.settle();
      expect(states(list)).toEqual(["not-paid"]);
    }
  });

  test("an older list doesn't credit a withdrawal that Umbra knows better", async () => {
    const { enter, order, world, shelf } = await desk({ landBy: "before" }, [
      1_200000n,
    ]);
    const { list } = enter();
    const more = order("withdraw", 1_000001n);
    await world.next(lost);
    await pay(list, order("withdraw"));
    await list.settle();
    const { saved } = shelf;
    await world.wait(20_001n);
    await world.set({
      terms: { withdraw: { relayerFee: usdcUnits(149_999n) } },
    });
    await world.next({ answer: "none", lands: 1n });
    await pay(list, more);
    await world.wait(1n);
    await world.arrive("payer", { units: 1_200000n });
    if (saved !== undefined) shelf.saved = saved;
    const older = enter().list;
    await older.settle();
    expect(states(older)).toEqual(["open"]);
    expect((await offered(older, more)).unknown).toHaveLength(1);
  });

  test("a look-alike keeps a withdrawal open whose notes aren't known", async () => {
    const { enter, order, world, see, app } = await desk({ landBy: "before" });
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("withdraw"));
    see.account = (view) => ({ ...view, payments: [] });
    const quote = await app.quote(order("withdraw"));
    if (typeof quote === "string") throw new Error(quote);
    await app.pay(quote, other);
    await world.wait(50_000n);
    await list.settle();
    expect(states(list)).toEqual(["open"]);
  });

  test("a slot older than the history isn't believed: only the way out goes on, and no old arrival counts", async () => {
    const { enter, order, world, see, app } = await desk({ landBy: "before" });
    const quote = await app.quote(order("home"));
    if (typeof quote === "string") throw new Error(quote);
    await app.pay(quote, other);
    await world.wait(10n);
    const { list } = enter();
    see.rules = (rules) => ({ ...rules, slot: rules.slot - 50n });
    for (const kind of others)
      expect(await list.ask(order(kind))).toBe("behind");
    await world.next(lost);
    const offer = await offered(list, order("home"));
    expect(offer.behind).toBe(true);
    expect(await list.pay(offer)).toEqual({ state: "unknown" });
    see.rules = (rules) => rules;
    see.account = (view) => ({ ...view, payments: [] });
    await world.wait(50_000n);
    await list.settle();
    expect(states(list)).toEqual(["not-paid"]);
  });

  test("an outdated slot doesn't end the wait for a payment Umbra let go", async () => {
    const { enter, order, world, shelf, see } = await desk();
    await world.next({ answer: "none", lands: 100n });
    await pay(enter().list, order("send"));
    delete shelf.saved;
    const { list } = enter();
    await list.settle();
    expect(list.state().held).toBe(true);
    await world.wait(100n);
    await world.set({ behind: 30n });
    see.rules = (rules) => ({ ...rules, slot: rules.slot - 50n });
    await list.settle();
    see.rules = (rules) => rules;
    for (let step = 0; step < 3; step++) {
      await world.wait(9n);
      expect(await list.ask(order("send"))).toBe("held");
    }
    await world.set({ behind: 0n });
    expect((await offered(list, order("send"))).unknown).toHaveLength(1);
  });

  test("a payment Umbra knows on other notes doesn't cast doubt", async () => {
    const { enter, order, world, app } = await desk();
    const quote = await app.quote(order("send"));
    if (typeof quote === "string") throw new Error(quote);
    await app.pay(quote, other);
    const { list } = enter();
    await world.next({ answer: "none", lands: 5n });
    await pay(list, order("withdraw"));
    await list.settle();
    await world.wait(5n);
    await list.settle();
    expect(states(list)).toEqual(["paid"]);
  });

  test("two different withdrawals stay open if the notes of one aren't known", async () => {
    const { enter, order, world, see } = await desk();
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("withdraw", 1_000000n));
    const { id } = only(list);
    see.account = (view) => ({
      ...view,
      payments: view.payments.filter((one) => one.id !== id),
    });
    await world.set({
      terms: { withdraw: { relayerFee: usdcUnits(149_999n) } },
    });
    await world.next({ answer: "none", lands: 1n });
    await pay(list, order("withdraw", 1_000001n));
    await list.settle();
    await world.wait(1n);
    await list.settle();
    expect(states(list)).toEqual(["open", "open"]);
  });

  test("two different withdrawals that look the same are told apart by their notes", async () => {
    const { enter, order, world } = await desk();
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("withdraw", 1_000000n));
    await world.set({
      terms: { withdraw: { relayerFee: usdcUnits(149_999n) } },
    });
    await world.next({ answer: "none", lands: 1n });
    await pay(list, order("withdraw", 1_000001n));
    await list.settle();
    await world.wait(1n);
    await list.settle();
    expect(states(list)).toEqual(["open", "paid"]);
  });

  test("an arrival after the last possible moment is someone else's", async () => {
    const all = await desk({ landBy: "before" });
    const { list } = all.enter();
    await all.world.next(lost);
    await pay(list, all.order("deposit"));
    const { landBy, id } = only(list);
    if (landBy === null) throw new Error("No last moment");
    const { saved } = all.shelf;
    await all.world.wait(landBy + 100n);
    const units = 1_000000n;
    const come = {
      direction: "in",
      wallet: all.me.wallet,
      token: "usdc",
      units,
    } as const;
    for (const [slot, state] of [
      [landBy, "paid"],
      [landBy + 1n, "not-paid"],
    ] as const) {
      all.see.account = (view) => ({
        ...view,
        payments: [{ id, notes: [], held: false }],
        history: [{ ...landing, slot, public: come }, ...view.history],
      });
      if (saved !== undefined) all.shelf.saved = saved;
      const fresh = all.enter().list;
      await fresh.settle();
      expect(states(fresh)).toEqual([state]);
    }
  });

  test("a deposit under way isn't mistaken for an equal one", async () => {
    const { enter, order, world, me, slot, see } = await desk();
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("deposit"));
    await world.wait(5n);
    const now = await slot();
    const come = { direction: "in", wallet: me.wallet, token: "usdc" } as const;
    see.account = (view) => ({
      ...view,
      history: [
        { ...landing, slot: now, public: { ...come, units: 1_000000n } },
        ...view.history,
      ],
    });
    await list.settle();
    expect(states(list)).toEqual(["open"]);
  });

  test("two tries on one note: one is paid, the other can't arrive", async () => {
    const { enter, order, world, see } = await desk({}, [1_200000n]);
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("home"));
    await list.settle();
    const [first] = list.state().payments ?? [];
    see.account = (view) => ({
      ...view,
      payments: view.payments.map((one) =>
        one.id === first?.id ? { ...one, held: false } : one,
      ),
    });
    await world.wait(20_001n);
    await world.next({ answer: "none", lands: 5n });
    expect(await pay(list, order("home"))).toEqual({ state: "unknown" });
    await list.settle();
    const [one, two] = list.state().payments ?? [];
    expect(two?.notes).toEqual(one?.notes);
    await world.wait(5n);
    await list.settle();
    expect(states(list)).toEqual(["paid", "not-paid"]);
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual(["paid", "not-paid"]);
  });

  test("two different withdrawals that look the same afterwards stay open", async () => {
    const { enter, order, world } = await desk({ landBy: "before" }, [
      1_200000n,
    ]);
    const { list } = enter();
    const [amount, more] = [1_000000n, 1_000001n];
    await world.next(lost);
    await pay(list, order("withdraw", amount));
    await list.settle();
    await world.wait(20_001n);
    await world.set({
      terms: { withdraw: { relayerFee: usdcUnits(149_999n) } },
    });
    await world.next({ answer: "none", lands: 1n });
    const offer = await offered(list, order("withdraw", more));
    const [first] = list.state().payments ?? [];
    expect(offer.quote).toMatchObject({
      leaves: first?.leaves,
      arrives: first?.arrives,
    });
    await list.pay(offer);
    await list.settle();
    await world.wait(1n);
    await list.settle();
    expect(states(list)).toEqual(["open", "open"]);
    expect(await list.ask(order("withdraw", amount))).toBe("open");
    expect(await list.ask(order("withdraw", more))).toBe("open");
  });

  test("a merge never takes the credit for a send on the same notes", async () => {
    const { enter, order, world } = await desk({}, [600000n, 600000n]);
    await world.set({
      terms: { merge: { relayerFee: usdcUnits(1_150000n) } },
    });
    const { list } = enter();
    await world.next(lost);
    await pay(list, order("merge"));
    await world.wait(20_001n);
    await world.next({ answer: "none", lands: 1n });
    await pay(list, order("send"));
    await world.wait(1n);
    await list.settle();
    expect(states(list)).toEqual(["not-paid", "paid"]);
  });
});

describe("payments that went through already", () => {
  test.each(kinds)("an equal %s that is paid is named", async (kind) => {
    const { enter, order, eve } = await desk({}, [
      1_200000n,
      1_200000n,
      1_200000n,
      1_200000n,
      1_200000n,
      1_200000n,
    ]);
    const { list } = enter();
    await pay(list, order(kind));
    expect(await offered(list, order(kind))).toMatchObject({
      ...nothingNew,
      paid: [only(list)],
    });
    if (kind === "merge") return;
    const [more, elsewhere] = [
      await offered(list, order(kind, 1_000001n)),
      await offered(list, order(kind, 1_000000n, eve)),
    ];
    expect(more.paid).toEqual([]);
    const alike = kind === "deposit" || kind === "home";
    expect(elsewhere.paid).toHaveLength(alike ? 1 : 0);
  });

  test("whoever presses again after a lost answer hears that it arrived", async () => {
    const { enter, order, world, sent } = await desk();
    await world.next({ answer: "none", lands: 5n });
    await pay(enter().list, order("send"));
    await world.wait(5n);
    const { list } = enter();
    const offer = await offered(list, order("send"));
    expect(offer).toMatchObject({
      open: [],
      paid: [{ id: sent[0]?.id, state: "paid" }],
      unknown: [],
    });
  });

  test("a wrong transaction from Umbra never makes one landing count twice", async () => {
    const { enter, order, see, world, truth } = await desk();
    const { list } = enter();
    await world.next({ answer: "none", lands: 5n });
    await pay(list, order("send"));
    await world.wait(5n);
    const [real] = (await truth()).history;
    if (real === undefined) throw new Error("Nothing landed");
    const { transaction } = real;
    see.account = (view) => ({ ...view, history: view.history.slice(1) });
    see.pay = async () => ({ state: "moved", transaction });
    await pay(list, order("withdraw"));
    see.account = (view) => view;
    await list.settle();
    expect(states(list)).toEqual(["open", "paid"]);
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual(["open", "paid"]);
  });
});

describe("payments the list doesn't know", () => {
  test.each(kinds)(
    "a %s from before is named when the list is gone",
    async (kind) => {
      const { enter, order, shelf, sent, truth, eve } = await desk({}, [
        1_200000n,
        1_200000n,
        1_200000n,
        1_200000n,
        1_200000n,
        1_200000n,
      ]);
      await pay(enter().list, order(kind));
      delete shelf.saved;
      const { list } = enter();
      const offer = await offered(list, order(kind));
      const [before] = (await truth()).history;
      const named = kind === "merge" ? [] : [before];
      expect(offer).toEqual({
        quote: offer.quote,
        ...nothingNew,
        unknown: named,
      });
      if (kind === "merge") return;
      expect((await offered(list, order(kind, 900000n))).unknown).toEqual(
        named,
      );
      const more = kind === "deposit" ? 1_000001n : 1_150001n;
      expect((await offered(list, order(kind, more))).unknown).toEqual([]);
      const elsewhere = await offered(list, order(kind, 1_000000n, eve));
      expect(elsewhere.unknown).toEqual(kind === "withdraw" ? [] : named);
      expect(await list.pay(offer)).toMatchObject({ state: "moved" });
      expect(sent).toHaveLength(2);
    },
  );

  test("another coin that went out isn't named", async () => {
    const { enter, order, see, truth, me } = await desk();
    const [note] = (await truth()).notes;
    if (note === undefined) throw new Error("No note");
    const move = { wallet: me.wallet, token: "another", units: 5_000000n };
    const coin = { ...note, token: "another", units: 5_000000n };
    see.account = (view) => ({
      ...view,
      history: [
        { ...landing, transaction: "x1", spent: [coin] },
        {
          ...landing,
          transaction: "x2",
          spent: [coin],
          public: { ...move, direction: "out" },
        },
        {
          ...landing,
          transaction: "x3",
          public: { ...move, direction: "in" },
        },
        ...view.history,
      ],
    });
    for (const kind of kinds)
      expect((await offered(enter().list, order(kind))).unknown).toEqual([]);
  });

  test("money that came in isn't a payment out", async () => {
    const { enter, order, world } = await desk();
    await world.arrive("payer", { units: 5_000000n });
    for (const kind of kinds)
      expect((await offered(enter().list, order(kind))).unknown).toEqual([]);
  });

  test("a payment in the list, or of another kind, isn't unknown", async () => {
    const { enter, order, shelf } = await desk();
    const { list } = enter();
    for (const kind of others) await pay(list, order(kind));
    for (const kind of others)
      expect((await offered(list, order(kind))).unknown).toEqual([]);
    delete shelf.saved;
    const fresh = enter().list;
    for (const kind of others)
      expect((await offered(fresh, order(kind))).unknown).toHaveLength(1);
  });

  test("a second unknown one after the yes asks again", async () => {
    const { enter, order, app, shelf, sent } = await desk();
    await pay(enter().list, order("send"));
    delete shelf.saved;
    const { list } = enter();
    const offer = await offered(list, order("send"));
    const elsewhere = await app.quote(order("send"));
    if (typeof elsewhere === "string") throw new Error(elsewhere);
    await app.pay(elsewhere, other);
    expect(await list.pay(offer)).toBe("changed");
    expect(sent).toHaveLength(1);
  });

  test("one that turns up after the yes asks again", async () => {
    const { enter, order, app, sent } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("send"));
    const elsewhere = await app.quote(order("send"));
    if (typeof elsewhere === "string") throw new Error(elsewhere);
    await app.pay(elsewhere, other);
    expect(await list.pay(offer)).toBe("changed");
    expect(sent).toEqual([]);
  });

  test("nothing new starts while Umbra holds a payment that isn't in the list", async () => {
    const { enter, order, world, shelf, sent } = await desk();
    await world.next({ answer: "none", lands: 50n });
    await pay(enter().list, order("send"));
    delete shelf.saved;
    const { list } = enter();
    for (const kind of others) expect(await list.ask(order(kind))).toBe("held");
    for (const kind of ["home", "merge"] as const)
      expect(await list.ask(order(kind))).toMatchObject({
        ...nothingNew,
        held: true,
      });
    await world.wait(50n);
    await world.set({ behind: 1n });
    await list.settle();
    expect(list.state().held).toBe(true);
    await world.set({ behind: 0n });
    const offer = await offered(list, order("send"));
    expect(offer).toMatchObject({ held: false, unknown: [{}] });
    expect(sent).toHaveLength(1);
  });

  test("history that always lags a little still catches up with a payment let go", async () => {
    const { enter, order, world, shelf } = await desk();
    await world.next({ answer: "none", lands: 50n });
    await pay(enter().list, order("send"));
    delete shelf.saved;
    await world.wait(10n);
    const { list } = enter();
    await list.settle();
    await world.set({ behind: 3n });
    await world.wait(43n);
    for (const held of [true, true, true, false]) {
      await list.settle();
      expect(list.state().held).toBe(held);
      await world.wait(1n);
    }
  });

  test("the way out goes on while Umbra holds an unknown payment, if the yes named it", async () => {
    const { enter, order, world, shelf } = await desk();
    await world.next(lost);
    await pay(enter().list, order("send"));
    delete shelf.saved;
    const { list } = enter();
    const offer = await offered(list, order("home"));
    expect(offer.held).toBe(true);
    expect(await list.pay(offer)).toMatchObject({ state: "moved" });
  });

  test("on a new computer the list says that it's new here", async () => {
    const { enter, order } = await desk();
    const { list } = enter();
    await list.settle();
    expect(list.state()).toMatchObject({ isNew: true, payments: [] });
    await pay(list, order("send"));
    const again = enter().list;
    await again.settle();
    expect(again.state().isNew).toBe(false);
  });
});

describe("a list that can't be read or saved", () => {
  const saved = {
    id: "00000000-0000-4000-8000-000000000001",
    order: { action: "withdraw", amount: "1000000", to: "wallet_bob" },
    leaves: "1150000",
    arrives: "997000",
    since: "20",
    landBy: null,
    notes: ["1"],
    state: "open",
  };
  const merge = {
    ...saved,
    id: other,
    order: { action: "merge" },
    landBy: "18446744073709551616",
    notes: null,
    state: "paid",
    transaction: "7",
  };

  test("a good list is read back whole", async () => {
    const { enter, shelf } = await desk();
    shelf.saved = JSON.stringify([saved, merge]);
    const { list } = enter();
    await list.settle();
    const terms = {
      leaves: usdcUnits(1_150000n),
      arrives: usdcUnits(997000n),
      since: 20n,
    };
    expect(list.state()).toMatchObject({ isNew: false, unsaved: false });
    expect(list.state().payments).toEqual([
      {
        ...terms,
        id: saved.id,
        order: {
          action: "withdraw",
          amount: usdcUnits(1_000000n),
          to: "wallet_bob",
        },
        landBy: null,
        notes: ["1"],
        state: "open",
      },
      {
        ...terms,
        id: other,
        order: { action: "merge" },
        landBy: 2n ** 64n,
        notes: null,
        state: "paid",
        transaction: "7",
      },
    ]);
  });

  const without = (key: string) =>
    Object.fromEntries(Object.entries(saved).filter(([name]) => name !== key));
  const wrong = (key: string, values: unknown[]) =>
    values.map((value) => [{ ...saved, [key]: value }]);
  const { order: withdrawal } = saved;
  test.each([
    null,
    {},
    "open",
    0,
    [null],
    [[]],
    { version: 2, payments: [saved] },
    [saved, saved],
    [merge, { ...merge, id: saved.id }],
    ...Object.keys(saved).map((key) => [without(key)]),
    ...wrong("more", [1]),
    ...wrong("id", ["1", other.toUpperCase().replace("8", "A"), null]),
    ...wrong("state", ["paid", "pending", null]),
    ...wrong("transaction", ["7"]),
    [{ ...merge, transaction: 7 }],
    ...wrong("order", [
      null,
      [],
      { action: "merge", to: "x" },
      { ...withdrawal, action: "refund" },
      { ...withdrawal, to: 5 },
      { ...withdrawal, amount: 1 },
      { ...withdrawal, more: 1 },
      { action: "withdraw", amount: "1" },
    ]),
    ...["leaves", "arrives", "since", "landBy"].flatMap((key) =>
      wrong(key, ["", "-1", "01", "1.0", " 1", "1e3", "0x1", 1, true]),
    ),
    ...["leaves", "arrives", "since"].flatMap((key) => wrong(key, [null])),
    ...["leaves", "arrives"].flatMap((key) => wrong(key, [`${2n ** 64n}`])),
    ...wrong("notes", ["1", [1], {}]),
    ...wrong("landBy", ["19"]),
  ])("a damaged list is never an empty list: %j", async (damaged) => {
    const { enter, order, shelf } = await desk();
    const text = JSON.stringify(damaged);
    shelf.saved = text;
    const { list } = enter();
    expect(await list.ask(order("send"))).toBe("unsaved");
    expect(list.state()).toMatchObject({
      payments: null,
      isNew: false,
      unsaved: true,
    });
    expect(shelf.saved).toBe(text);
  });

  const small = [300000n, 300000n, 300000n, 300000n, 300000n];
  test.each(["damaged", "unreadable", "no box"])(
    "a withdrawal to the wallet that signed works without a list, also when it needs combining: %s",
    async (how) => {
      const { enter, order, shelf, sent, truth } = await desk({}, small);
      if (how === "damaged") shelf.saved = "{}";
      const { saved: before } = shelf;
      shelf.unreadable = how === "unreadable";
      const { list } = enter(undefined, how !== "no box");
      for (const kind of others)
        expect(await list.ask(order(kind))).toBe("unsaved");
      expect(await list.ask(order("home"))).toBe("too-many-notes");
      for (const kind of ["merge", "home"] as const) {
        const offer = await offered(list, order(kind, 700000n));
        expect(offer).toMatchObject({ ...nothingNew, unsaved: true });
        expect(await list.pay(offer)).toMatchObject({ state: "moved" });
      }
      expect(sent.map((one) => one.order.action)).toEqual([
        "merge",
        "withdraw",
      ]);
      expect((await truth()).history[0]?.public?.direction).toBe("out");
      expect(shelf.saved).toBe(before);
    },
  );

  test("the way out works on a full disk, and is written down again as soon as that works", async () => {
    const { enter, order, shelf, sent } = await desk();
    const { list } = enter();
    shelf.full = true;
    expect(await pay(list, order("home"))).toBe("changed");
    expect(sent).toEqual([]);
    const offer = await offered(list, order("home"));
    expect(offer.unsaved).toBe(true);
    expect(await list.pay(offer)).toMatchObject({ state: "moved" });
    expect(states(list)).toEqual(["paid"]);
    expect(shelf.saved).toBeUndefined();
    const next = await offered(list, order("home"));
    shelf.full = false;
    expect(await list.pay(next)).toMatchObject({ state: "moved" });
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual(["paid", "paid"]);
  });

  test("a disk that never answers counts as unreadable after three seconds, and the way out works", async () => {
    const { enter, order, shelf } = await desk();
    shelf.stuck = "read";
    const { list } = enter();
    vi.useFakeTimers();
    const asked: unknown[] = [];
    const press = async () => {
      asked.push(await list.ask(order("send")));
    };
    void press();
    await vi.advanceTimersByTimeAsync(2999);
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toEqual(["unsaved"]);
    expect(list.state().payments).toBeNull();
    expect(await pay(list, order("home"))).toMatchObject({ state: "moved" });
  });

  test("a save that takes too long isn't sent, and never lands on newer data", async () => {
    const { enter, order, shelf, sent } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("send"));
    const free = Promise.withResolvers<void>();
    shelf.stuck = "write";
    shelf.free = free.promise;
    vi.useFakeTimers();
    const answers: unknown[] = [];
    const press = async () => {
      answers.push(await list.pay(offer));
    };
    void press();
    await vi.advanceTimersByTimeAsync(3000);
    expect(answers).toEqual(["unsaved"]);
    expect(sent).toEqual([]);
    delete shelf.stuck;
    free.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(shelf.saved).toBeUndefined();
    expect(await pay(list, order("send"))).toMatchObject({ state: "moved" });
    expect(states(list)).toEqual(["paid"]);
  });

  test("a disk with room for the old list but not for one more entry doesn't block the way out", async () => {
    const { enter, order, shelf, sent } = await desk({}, [
      1_200000n,
      1_200000n,
      1_200000n,
      1_200000n,
      1_200000n,
      1_200000n,
    ]);
    const { list } = enter();
    await pay(list, order("send"));
    shelf.room = (shelf.saved?.length ?? 0) + 10;
    expect(await pay(list, order("send", 1_100000n))).toBe("unsaved");
    expect(await pay(list, order("send", 1_100000n))).toBe("unsaved");
    expect(sent).toHaveLength(1);
    for (const kind of ["merge", "home"] as const) {
      const offer = await offered(list, order(kind));
      expect(offer.unsaved).toBe(true);
      expect(await list.pay(offer)).toMatchObject({ state: "moved" });
    }
    expect(sent).toHaveLength(3);
    delete shelf.room;
    expect(await pay(list, order("send", 1_100000n))).toMatchObject({
      state: "moved",
    });
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual(["paid", "paid", "paid", "paid"]);
  });

  test.each(["full", "damaged"])(
    "a withdrawal that couldn't be written down is still named while the room is open: %s",
    async (how) => {
      const { enter, order, shelf, sent, world } = await desk();
      if (how === "damaged") shelf.saved = "{}";
      const { list } = enter();
      shelf.full = how === "full";
      if (how === "full") await pay(list, order("home"));
      expect(sent).toEqual([]);
      const [first, second] = [
        await offered(list, order("home")),
        await offered(list, order("home")),
      ];
      await world.next({ answer: "none", lands: 5n });
      expect(await list.pay(first)).toEqual({ state: "unknown" });
      expect(await list.pay(second)).toBe("changed");
      expect((await offered(list, order("home"))).open).toMatchObject([
        { id: sent[0]?.id, state: "open" },
      ]);
      await world.wait(5n);
      await list.settle();
      const third = await offered(list, order("home"));
      expect(third).toMatchObject({ open: [], unknown: [] });
      expect(sent).toHaveLength(1);
      shelf.full = false;
      await list.settle();
      expect(states(list)).toEqual(how === "full" ? ["paid"] : undefined);
      expect(shelf.saved?.includes(sent[0]?.id ?? "-")).toBe(how === "full");
    },
  );

  test("an entry that lands on the disk too late, for a payment that was never sent, is taken back", async () => {
    const { enter, order, shelf, sent } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("send"));
    vi.useFakeTimers();
    const answers: unknown[] = [];
    const press = async () => {
      answers.push(await list.pay(offer));
    };
    shelf.slow = 3025;
    void press();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(answers).toEqual(["unsaved"]);
    expect(sent).toEqual([]);
    delete shelf.slow;
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual([]);
  });

  test("saving that fails once after the yes asks again", async () => {
    const { enter, order, shelf, sent, world } = await desk();
    const { list } = enter();
    await world.next(lost);
    const offer = await offered(list, order("home"));
    await pay(list, order("send"));
    shelf.full = true;
    list.subscribe(() => {
      if (list.state().unsaved) shelf.full = false;
    });
    expect(await list.pay(offer)).toBe("changed");
    expect(sent).toHaveLength(1);
  });

  test("the way out stays open while history is late or silent", async () => {
    for (const how of ["late", "silent"] as const) {
      const { enter, order, world, see, sent } = await desk();
      const { list } = enter();
      if (how === "late") await world.set({ behind: 5n });
      else see.account = () => null;
      for (const kind of others)
        expect(await list.ask(order(kind))).toBe("behind");
      const offer = await offered(list, order("home"));
      expect(offer).toMatchObject({ ...nothingNew, behind: true });
      expect(await list.pay(offer)).toMatchObject({ state: "moved" });
      expect(sent).toHaveLength(1);
      expect(states(list)).toEqual(["paid"]);
    }
  });

  test("trouble after the yes asks again, also on the way out", async () => {
    const { enter, order, see, sent, app, shelf, world } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("home"));
    see.account = () => null;
    expect(await list.pay(offer)).toBe("changed");
    see.account = (view) => view;
    shelf.full = true;
    expect(await list.pay(offer)).toBe("changed");
    shelf.full = false;
    await world.next({ answer: "none", lands: null });
    const stranger = await app.quote(order("send"));
    if (typeof stranger === "string") throw new Error(stranger);
    await app.pay(stranger, other);
    expect(await list.pay(offer)).toBe("changed");
    expect(sent).toEqual([]);
  });

  test("a payment Umbra holds that turns up after the yes asks again, also on the way out", async () => {
    const { enter, order, sent, app, world } = await desk();
    const { list } = enter();
    const offer = await offered(list, order("home"));
    await world.next(lost);
    const stranger = await app.quote(order("send"));
    if (typeof stranger === "string") throw new Error(stranger);
    await app.pay(stranger, other);
    expect(await list.pay(offer)).toBe("changed");
    expect(sent).toEqual([]);
  });

  test("amounts and note sums survive saving to the unit, up to the largest", async () => {
    const most = 2n ** 64n - 1n;
    const leaves = most - 1n;
    for (const units of [leaves - 150000n, 1_000001n]) {
      const { enter, order, world, shelf } = await desk({}, [most]);
      const { list } = enter();
      await world.next({ answer: "none", lands: 1n });
      const offer = await offered(list, order("withdraw", units));
      await list.pay(offer);
      const again = enter().list;
      await again.settle();
      expect(only(again)).toMatchObject({
        order: order("withdraw", units),
        leaves: offer.quote.leaves,
        arrives: offer.quote.arrives,
      });
      await world.wait(1n);
      await again.settle();
      expect(states(again)).toEqual(["paid"]);
      expect(shelf.saved).toContain(`"${offer.quote.leaves.raw}"`);
    }
  });
});

describe("the room locks", () => {
  test.each([
    [0, "account", 0, 0],
    [1, "rules", 0, 0],
    [2, "rules", 0, 0],
    [3, "write payments", 0, 0],
    [4, "pay", 1, 1],
    [5, "write payments", 1, 1],
  ])(
    "at moment %i (%s): nothing leaves after it, and what's saved comes back",
    async (at, event, saved, sends) => {
      const { enter, order, events, sent } = await desk();
      const { list, lock } = enter();
      const offer = await offered(list, order("send"));
      events.length = 0;
      const push = events.push.bind(events);
      events.push = (now) => {
        if (events.length === at) lock();
        return push(now);
      };
      expect(await list.pay(offer)).toBe("locked");
      expect(events[at]).toBe(event);
      expect(events.slice(at + 1)).toEqual([]);
      expect(sent).toHaveLength(sends);
      expect(await list.ask(order("send"))).toBe("locked");
      events.push = push;
      const again = enter().list;
      await again.settle();
      expect(states(again)).toEqual(["paid"].slice(0, saved));
    },
  );

  test("while Umbra prepares: the answer is ignored, and the payment comes back open", async () => {
    const { enter, order, world } = await desk();
    const { list, lock } = enter();
    await world.during("proving", lock);
    await world.next({ answer: "moved", lands: 5n });
    expect(await pay(list, order("send"))).toBe("locked");
    await list.dismiss(other);
    await list.settle();
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual(["paid"]);
  });

  test("between saving and paying: nothing leaves, and it comes back open", async () => {
    const { enter, order, shelf, sent } = await desk();
    const { list, lock } = enter();
    const offer = await offered(list, order("send"));
    shelf.done = lock;
    expect(await list.pay(offer)).toBe("locked");
    expect(sent).toEqual([]);
    delete shelf.done;
    const again = enter().list;
    await again.settle();
    expect(states(again)).toEqual(["open"]);
  });

  test("while a payment waits: locked counts more than paying", async () => {
    const { list, lock, order, answered } = await waiting();
    await vi.advanceTimersByTimeAsync(1);
    lock();
    expect(await list.ask(order("home"))).toBe("locked");
    await vi.advanceTimersByTimeAsync(1);
    expect(answered).toEqual(["locked"]);
  });

  test("a locked list forgets what it knew, even for whoever still holds it", async () => {
    const { enter, order } = await desk();
    const { list, lock } = enter();
    await pay(list, order("send"));
    const heard: unknown[] = [];
    list.subscribe(() => heard.push(list.state()));
    lock();
    expect(list.state()).toMatchObject({ payments: null, paying: false });
    expect(heard).toEqual([]);
  });

  test("one room has one list, however often it's opened", async () => {
    const { app, me, order, sent, enter, world } = await desk();
    const { signal } = new AbortController();
    const saves: unknown[] = [];
    const box = {
      read: async () => undefined,
      write: async (_: string, value: unknown) => {
        saves.push(value);
      },
    };
    const room = { box, signal, address: me.wallet };
    const one = openPayments(app, room, world.token);
    const two = openPayments(app, room, world.token);
    expect(one).toBe(two);
    const offers = [
      await offered(one, order("send")),
      await offered(two, order("send")),
    ] as const;
    const answers = [one.pay(offers[0]), two.pay(offers[1])];
    expect(await Promise.all(answers)).toMatchObject([
      { state: "moved" },
      "paying",
    ]);
    expect(enter().list).not.toBe(one);
    expect(sent).toEqual([]);
    await world.close(app);
  });

  test("a locked list answers at once and touches nothing", async () => {
    const { enter, order, events } = await desk();
    const { list, lock } = enter();
    const offer = await offered(list, order("home"));
    lock();
    events.length = 0;
    expect(await list.ask(order("home"))).toBe("locked");
    expect(await list.pay(offer)).toBe("locked");
    await list.settle();
    expect(events).toEqual([]);
  });
});

test("no address, amount or number appears in an error or the console", async () => {
  const said: unknown[][] = [];
  for (const how of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, how).mockImplementation((...words: unknown[]) => {
      said.push(words);
    });
  const { enter, order, shelf, see } = await desk();
  for (const trouble of ["unreadable", "full"] as const) {
    const { list } = enter();
    shelf[trouble] = true;
    see.account = trouble === "full" ? (view) => view : () => null;
    const work = [
      list.settle(),
      list.ask(order("send")),
      list.ask(order("home")),
      list.dismiss(other),
    ];
    for (const { status } of await Promise.allSettled(work))
      expect(status).toBe("fulfilled");
    const offer = await list.ask(order("home"));
    if (typeof offer !== "string") await list.pay(offer);
    shelf[trouble] = false;
  }
  expect(said).toEqual([]);
  vi.restoreAllMocks();
});
