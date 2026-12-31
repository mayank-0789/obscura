import { canWithdrawAlone, usdcUnits } from "@obscura/money";
import {
  type Account,
  type Action,
  type Note,
  noteValue,
  type Order,
  packMessage,
  type PaymentId,
  type Quote,
  readMessage,
  type Refusal,
  type Umbra,
} from "@obscura/umbra";
import { describe, expect, test } from "vitest";
import { pretendUmbra } from "./pretend-umbra.ts";

const connections: [string, typeof pretendUmbra][] = [
  ["in memory", pretendUmbra],
];
const actions = ["deposit", "send", "withdraw", "merge"] satisfies Action[];
const id = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const cost = 1_150000n;
const windows = {
  deposit: 300n,
  send: 4200n,
  withdraw: 20000n,
  merge: 20000n,
  register: 300n,
};

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing value");
  return value;
}

async function register(app: Umbra) {
  expect((await app.register()).state).toBe("moved");
}

function unexpectedProof() {
  expect.fail("Unexpected proof");
}

async function account(app: Umbra) {
  return required(await app.account());
}

async function quoted(app: Umbra, order: Order) {
  const result = await app.quote(order);
  if (typeof result === "string") throw new Error(result);
  return result;
}

function ids(notes: readonly Note[]) {
  return notes.map((note) => note.id);
}

function balance(view: Account) {
  return view.notes.reduce((sum, note) => sum + note.units, 0n);
}

describe.each(connections)("%s", (_label, connect) => {
  async function setup(
    action: Action = "send",
    notes = [cost, cost],
    options: {
      wallet?: bigint;
      registered?: boolean;
      recipient?: boolean;
      settings?: Parameters<typeof connect>[0];
    } = {},
  ) {
    const world = connect(options.settings);
    const payer = await world.join("payer", {
      units: options.wallet ?? 5_000000n,
    });
    const recipient = await world.join("receiver", { units: 0n });
    const app = await world.open("payer");
    const receiver = await world.open("receiver");
    if (options.registered !== false) await register(app);
    if (options.recipient !== false) await register(receiver);
    for (const units of notes) await world.arrive("payer", { units });
    const order: Order =
      action === "merge"
        ? { action }
        : {
            action,
            amount: usdcUnits(1_000000n),
            to: action === "withdraw" ? recipient.wallet : recipient.address,
          };
    const quote = () => quoted(app, order);
    const snapshot = async () => ({
      sent: await world.sendings(),
      payer: await world.walletUnits(payer.wallet),
      destination: await world.walletUnits(recipient.wallet),
      account: await account(app),
      receiver: await account(receiver),
    });
    async function refusal(
      offer: Quote,
      {
        paymentId = id,
        text,
        checkQuote = false,
        unreachable = false,
      }: {
        paymentId?: PaymentId;
        text?: string;
        checkQuote?: boolean;
        unreachable?: boolean;
      } = {},
    ) {
      const before = await snapshot();
      await world.set({ unreachable });
      const reason = checkQuote ? await app.quote(offer.order) : undefined;
      const result = await app.pay(offer, paymentId, text);
      await world.set({ unreachable: false });
      expect(await snapshot()).toEqual(before);
      if (result.state !== "untouched") throw new Error(result.state);
      expect(reason).toBe(checkQuote ? result.reason : undefined);
      return result.reason;
    }
    return {
      world,
      app,
      receiver,
      payer,
      recipient,
      order,
      quote,
      snapshot,
      refusal,
    };
  }

  for (const action of ["deposit", "send", "withdraw"] satisfies Action[]) {
    const deposit = action === "deposit";

    test(`${action} refuses a bad address before sending`, async () => {
      const { quote, refusal } = await setup(action);
      const offer = await quote();
      const prefix = action === "withdraw" ? "wallet_" : "nimbus_devnet_";
      for (const to of [
        "",
        "bad address",
        prefix,
        ...[" x", "x x", "x ", "!x", "x!x", "x!"].map((name) => prefix + name),
      ]) {
        const order = { action, to, amount: usdcUnits(1_000000n) };
        expect(await refusal({ ...offer, order }, { checkQuote: true })).toBe(
          "bad-address",
        );
      }
    });

    test(`${action} needs the full balance including fees`, async () => {
      const offer = await (await setup(action)).quote();
      const needed = offer.leaves.raw;
      const short = await setup(action, [needed - 1n], { wallet: needed - 1n });
      expect(await short.refusal(offer, { checkQuote: true })).toBe(
        "not-enough",
      );
      for (const units of [needed, needed + 1n]) {
        const { app, quote } = await setup(action, [units], { wallet: units });
        expect((await app.pay(await quote(), id)).state).toBe("moved");
      }
    });

    test(`${action} checks the minimum on what arrives`, async () => {
      const { app, quote, refusal, recipient } = await setup(action);
      const offer = await quote();
      const to = action === "withdraw" ? recipient.wallet : recipient.address;
      const minimum = { deposit: 151000n, send: 1002n, withdraw: 1004n }[
        action
      ];
      const order = (units: bigint) => ({
        action,
        to,
        amount: usdcUnits(units),
      });
      expect(
        await refusal(
          { ...offer, order: order(deposit ? 150000n : 1n) },
          { checkQuote: true },
        ),
      ).toBe("nothing-arrives");
      expect(
        await refusal(
          { ...offer, order: order(minimum - 1n) },
          { checkQuote: true },
        ),
      ).toBe("below-minimum");
      for (const delta of [0n, 1n]) {
        expect((await quoted(app, order(minimum + delta))).arrives.raw).toBe(
          1000n + delta,
        );
      }
    });
  }

  for (const action of ["deposit", "send"] satisfies Action[]) {
    test(`${action} refuses another network or an unregistered receiver`, async () => {
      const { quote, refusal } = await setup(action);
      const offer = await quote();
      for (const [to, reason] of [
        ["nimbus_testnet_receiver", "wrong-network"],
        ["nimbus_devnet_missing", "recipient-not-registered"],
      ] satisfies [string, Refusal][]) {
        const order = { action, to, amount: usdcUnits(1_000000n) };
        expect(await refusal({ ...offer, order }, { checkQuote: true })).toBe(
          reason,
        );
      }
      const missing = await setup(action, [cost], { recipient: false });
      expect(await missing.refusal(offer, { checkQuote: true })).toBe(
        "recipient-not-registered",
      );
    });

    test(`${action} to self records one entry with all notes and the full message`, async () => {
      const deposit = action === "deposit";
      const notes = deposit ? [] : [cost + 1n];
      const { app, snapshot } = await setup(action, notes, {
        settings: { messages: "all", showsPayer: true },
      });
      const offer = await quoted(app, {
        action,
        to: app.address,
        amount: usdcUnits(1_000000n),
      });
      const before = await snapshot();
      const text = "x".repeat(112);
      expect((await app.pay(offer, id, text)).state).toBe("moved");
      const { account: view, payer } = await snapshot();
      const entry = required(view.history[0]);
      expect(view.history.slice(1)).toEqual(before.account.history);
      expect(entry.spent).toEqual(before.account.notes);
      expect(entry.received.map((note) => note.units)).toEqual(
        deposit ? [offer.arrives.raw] : [1n, offer.arrives.raw],
      );
      expect(entry.message).toHaveLength(128);
      expect(entry.message).toEqual(packMessage(id, text));
      expect(entry.payer).toBeNull();
      expect(view.notes).toEqual(entry.received);
      expect(balance(view)).toBe(offer.arrives.raw + (deposit ? 0n : 1n));
      expect(payer).toBe(before.payer - (deposit ? offer.leaves.raw : 0n));
    });
  }

  for (const action of ["deposit", "withdraw"] satisfies Action[]) {
    test(`${action} stops at a screening refusal`, async () => {
      const { world, quote, payer, recipient, refusal } = await setup(action);
      const offer = await quote();
      await world.set({
        refused: [action === "deposit" ? payer.wallet : recipient.wallet],
      });
      expect(await refusal(offer, { checkQuote: true })).toBe("screening");
    });
  }

  test.each([
    ["send", "payer"],
    ["withdraw", "payer"],
    ["deposit", "recipient"],
    ["send", "recipient"],
  ] satisfies [Action, "payer" | "recipient"][])(
    "%s moves when screening refuses only the %s's wallet",
    async (action, side) => {
      const ctx = await setup(action);
      await ctx.world.set({ refused: [ctx[side].wallet] });
      expect((await ctx.app.pay(await ctx.quote(), id)).state).toBe("moved");
    },
  );

  for (const action of ["send", "withdraw"] satisfies Action[]) {
    test(`${action} with zero amount and fee delivers nothing with empty, free or held notes`, async () => {
      const { world, app, quote, refusal, recipient } = await setup(action, []);
      const zero = usdcUnits(0n);
      await world.set({ terms: { [action]: { relayerFee: zero } } });
      const to = action === "withdraw" ? recipient.wallet : recipient.address;
      const offer: Quote = {
        order: { action, to, amount: zero },
        leaves: zero,
        arrives: zero,
        relayerFee: zero,
        protocolFee: zero,
        expires: (await account(app)).through,
        landBy: null,
      };
      const check = () => refusal(offer, { checkQuote: true });
      expect(await check()).toBe("nothing-arrives");
      await world.arrive("payer", { units: cost });
      expect(await check()).toBe("nothing-arrives");
      await world.next({ answer: "pending", lands: null });
      expect((await app.pay(await quote(), id)).state).toBe("pending");
      expect(await check()).toBe("nothing-arrives");
    });

    test(`${action} refuses changed terms when the fee rises while proving with exact funds`, async () => {
      const { world, quote, refusal } = await setup(action, [cost]);
      await world.during("proving", () =>
        world.set({ terms: { [action]: { relayerFee: usdcUnits(150001n) } } }),
      );
      expect(await refusal(await quote())).toBe("terms-changed");
    });

    test(`${action} takes at most three notes, largest first`, async () => {
      const offer = await (await setup(action)).quote();
      const split = (largest: bigint) =>
        setup(action, [1n, 300000n, largest, 350000n]);
      const short = await split(499999n);
      expect(await short.refusal(offer, { checkQuote: true })).toBe(
        "too-many-notes",
      );
      for (const delta of [0n, 1n]) {
        const largest = 500000n + delta;
        const { app, quote } = await split(largest);
        expect((await app.pay(await quote(), id)).state).toBe("moved");
        const view = await account(app);
        expect(view.history[0]?.spent.map((n) => n.units)).toEqual([
          largest,
          350000n,
          300000n,
        ]);
        expect(balance(view)).toBe(1n + delta);
      }
    });
  }

  test.each(["deposit", "withdraw", "merge"] satisfies Action[])(
    "%s refuses text without a message channel",
    async (action) => {
      const { quote, refusal } = await setup(action);
      for (const text of ["", "x"])
        expect(await refusal(await quote(), { text })).toBe("no-messages");
    },
  );

  test.each([
    ...actions.map((action) => [action, "all"] as const),
    ["send", "sends"] as const,
  ])(
    "the payer reads 44 bytes of a %s message with messages %s and private receivers read it all",
    async (action, messages) => {
      const { app, receiver, quote } = await setup(action, [cost, cost], {
        settings: { messages },
      });
      const text = "é".repeat(56);
      expect((await app.pay(await quote(), id, text)).state).toBe("moved");
      expect((await account(app)).history[0]?.message).toEqual(
        packMessage(id, text.slice(0, 14)),
      );
      expect(
        (await account(receiver)).history.map((entry) => entry.message),
      ).toEqual(
        action === "deposit" || action === "send"
          ? [packMessage(id, text)]
          : [],
      );
    },
  );

  test("pay checks ID, length, channel, expiry and availability in order", async () => {
    const { quote, refusal, world } = await setup("deposit");
    const offer = await quote();
    await world.wait(831n);
    const text = "x".repeat(113);
    const paymentId = "00000000-0000-1000-8000-000000000001";
    expect(await refusal(offer, { paymentId, text })).toBe("bad-id");
    expect(await refusal(offer, { text })).toBe("message-too-long");
    expect(await refusal(offer, { text: "" })).toBe("no-messages");
    expect(await refusal(offer, { unreachable: true })).toBe("quote-expired");
  });

  test("quote and pay check availability, pause, registration, destination, screening and funds in order", async () => {
    const offer = await (await setup("deposit")).quote();
    const { world, app, receiver, payer, recipient, refusal } = await setup(
      "deposit",
      [],
      {
        wallet: 0n,
        registered: false,
        recipient: false,
      },
    );
    const check = (to: string, unreachable = false) =>
      refusal(
        {
          ...offer,
          order: { action: "deposit", amount: offer.relayerFee, to },
        },
        { checkQuote: true, unreachable },
      );
    await world.set({ paused: ["deposit"], refused: [payer.wallet] });
    expect(await check("nimbus_", true)).toBe("unavailable");
    expect(await check("nimbus_")).toBe("paused");
    await world.set({ paused: [] });
    expect(await check("nimbus_")).toBe("not-registered");
    await register(app);
    expect(await check("nimbus_")).toBe("wrong-network");
    expect(await check("nimbus_devnet_")).toBe("bad-address");
    expect(await check(recipient.address)).toBe("recipient-not-registered");
    await register(receiver);
    expect(await check(recipient.address)).toBe("screening");
    await world.set({ refused: [] });
    expect(await check(recipient.address)).toBe("not-enough");
    await world.join("payer", { units: offer.leaves.raw });
    expect(await check(recipient.address)).toBe("nothing-arrives");
  });

  test("busy takes priority when the free balance needs more than three notes", async () => {
    const { app, world, quote, refusal } = await setup("send", [
      cost,
      300000n,
      300000n,
      300000n,
      300000n,
    ]);
    const offer = await quote();
    await world.next({ answer: "none", lands: null });
    expect((await app.pay(offer, id)).state).toBe("unknown");
    expect(await refusal(offer, { checkQuote: true })).toBe("busy");
  });

  test("too-many-notes counts only free notes", async () => {
    const { world, app, quote, recipient } = await setup("send", [
      cost,
      cost,
      cost,
      cost,
    ]);
    const order = {
      action: "send",
      amount: usdcUnits(4_000000n),
      to: recipient.address,
    } satisfies Order;
    expect(await app.quote(order)).toBe("too-many-notes");
    await world.next({ answer: "pending", lands: null });
    expect((await app.pay(await quote(), id)).state).toBe("pending");
    expect(await app.quote(order)).toBe("not-enough");
  });

  test("a change in terms comes before the parallel payment check", async () => {
    const { world, app, quote, refusal } = await setup("deposit", [], {
      settings: { parallel: false },
    });
    const offer = await quote();
    await world.next({ answer: "pending", lands: null });
    expect((await app.pay(offer, id)).state).toBe("pending");
    expect(await refusal({ ...offer, arrives: offer.leaves })).toBe(
      "terms-changed",
    );
  });

  test.each(["terms-changed", "recipient-changed", "declined"])(
    "after proving a deposit reports %s before later refusals",
    async (reason) => {
      const { world, app, quote } = await setup("deposit", [], {
        settings: { parallel: false },
      });
      const second = await world.open("payer", "second");
      const offer = await quote();
      await world.next({ answer: "pending", lands: null });
      await world.during("proving", async () => {
        expect((await second.pay(offer, other)).state).toBe("pending");
        await world.set({ declines: true });
        if (reason !== "declined") await world.rotate("receiver");
        if (reason === "terms-changed")
          await world.set({
            terms: { deposit: { relayerFee: usdcUnits(150001n) } },
          });
      });
      expect(await app.pay(offer, id)).toEqual({ state: "untouched", reason });
    },
  );

  async function attempt(action: keyof typeof windows) {
    const ctx =
      action === "register"
        ? await setup("send", [], { registered: false, recipient: false })
        : await setup(action);
    const run = async () =>
      action === "register"
        ? ctx.app.register()
        : ctx.app.pay(await ctx.quote(), id);
    return { ...ctx, run };
  }

  const kinds: (keyof typeof windows)[] = [...actions, "register"];
  for (const action of kinds) {
    test.each([-1n, windows[action] + 1n])(
      `${action} rejects a landing outside its window at offset %s`,
      async (lands) => {
        const { world, run } = await attempt(action);
        await world.next({ answer: "moved", lands });
        await expect(run()).rejects.toThrow("Landing outside window");
      },
    );
  }

  test("a closed tab rejects every call and a second close", async () => {
    const { app, world, quote, order } = await setup();
    const offer = await quote();
    await world.close(app);
    await world.during("proving", unexpectedProof);
    for (const call of [
      () => app.rules(),
      () => app.register(),
      () => app.quote(order),
      () => app.pay(offer, id),
      () => app.account(),
      () => world.close(app),
    ]) {
      await expect(call()).rejects.toThrow("Closed tab");
    }
  });

  test.each(["pay", "register"])(
    "closing after zero to six ticks stops %s at once",
    async (method) => {
      for (let ticks = 0; ticks <= 6; ticks++) {
        const { world, app, quote } = await setup("send", [cost], {
          registered: method === "pay",
        });
        const observer = await world.open("payer");
        const call =
          method === "pay" ? app.pay(await quote(), id) : app.register();
        const answer = () => Promise.race([call, Promise.resolve(null)]);
        for (let i = 0; i < ticks; i++) await Promise.resolve();
        const before = answer();
        const sent = world.sendings();
        const rules = observer.rules();
        await world.close(app);
        for (let i = 0; i < 6; i++) await Promise.resolve();
        expect(await world.sendings(), `tick ${ticks}`).toBe(await sent);
        expect(await observer.rules(), `tick ${ticks}`).toEqual(await rules);
        expect(await answer(), `tick ${ticks}`).toBe(await before);
      }
    },
  );

  async function interrupt(
    action: keyof typeof windows,
    step: "proving" | "sent",
  ) {
    const { app, world, order, snapshot, run } = await attempt(action);
    const before = await snapshot();
    const closed = Promise.withResolvers<void>();
    await world.during(step, async () => {
      await world.close(app);
      closed.resolve();
    });
    let answered = false;
    const call = run().finally(() => {
      answered = true;
    });
    await Promise.race([closed.promise, call]);
    await expect(app.account()).rejects.toThrow(Error);
    const restarted = await world.open("payer");
    return { world, order, before, restarted, answered: () => answered };
  }

  for (const action of actions) {
    const deposit = action === "deposit";
    const privateRecipient = deposit || action === "send";
    const lifetime = deposit ? 830n : 280n;
    const limit = windows[action];

    test(`${action} refuses an unregistered payer before sending`, async () => {
      const offer = await (await setup(action)).quote();
      const unregistered = await setup(action, [cost, cost], {
        registered: false,
      });
      expect(await unregistered.refusal(offer, { checkQuote: true })).toBe(
        "not-registered",
      );
    });

    test(`${action} refuses before sending when paused or unreachable`, async () => {
      const { world, quote, refusal } = await setup(action);
      const offer = await quote();
      for (const paused of [[action], actions]) {
        await world.set({ paused });
        expect(await refusal(offer, { checkQuote: true })).toBe("paused");
      }
      await world.set({ paused: [] });
      expect(
        await refusal(offer, { checkQuote: true, unreachable: true }),
      ).toBe("unavailable");
    });

    test(`${action} checks the ID and message before sending`, async () => {
      const { quote, refusal } = await setup(action, [cost, cost], {
        settings: { messages: "all" },
      });
      const offer = await quote();
      expect(
        await refusal(offer, {
          paymentId: "00000000-0000-1000-8000-000000000001",
        }),
      ).toBe("bad-id");
      expect(await refusal(offer, { text: "é".repeat(56) + "x" })).toBe(
        "message-too-long",
      );
    });

    test(`${action} accepts the last slot of a quote and refuses one later`, async () => {
      for (const delta of [-1n, 0n, 1n]) {
        const { app, world, quote, refusal } = await setup(action);
        const offer = await quote();
        expect(offer.expires).toBe((await account(app)).through + lifetime);
        await world.wait(lifetime + delta);
        const result =
          delta > 0n ? await refusal(offer) : (await app.pay(offer, id)).state;
        expect(result).toBe(delta > 0n ? "quote-expired" : "moved");
      }
    });

    test(`${action} refuses a change in each quoted amount before sending`, async () => {
      const { quote, refusal } = await setup(action);
      const offer = await quote();
      const amounts = [
        "leaves",
        "protocolFee",
        "relayerFee",
        "arrives",
      ] satisfies (keyof Quote)[];
      for (const field of amounts) {
        for (const delta of offer[field].raw === 0n ? [1n] : [-1n, 1n]) {
          const units = offer[field].raw + delta;
          expect(await refusal({ ...offer, [field]: usdcUnits(units) })).toBe(
            "terms-changed",
          );
        }
      }
    });

    const changes: [
      string,
      Refusal,
      (ctx: Awaited<ReturnType<typeof setup>>) => Promise<void>,
    ][] = [
      [
        "the quote runs out",
        "quote-expired",
        ({ world }) => world.wait(lifetime + 1n),
      ],
      [
        "the relayer fee changes",
        "terms-changed",
        ({ world }) =>
          world.set({
            terms: { [action]: { relayerFee: usdcUnits(150001n) } },
          }),
      ],
      ["paused", "paused", ({ world }) => world.set({ paused: [action] })],
      [
        "unreachable",
        "unavailable",
        ({ world }) => world.set({ unreachable: true }),
      ],
    ];
    if (action === "send" || action === "withdraw")
      changes.push([
        "the rate changes",
        "terms-changed",
        ({ world }) => world.set({ terms: { [action]: { rate: 40n } } }),
      ]);
    if (privateRecipient)
      changes.push([
        "the receiver changes keys",
        "recipient-changed",
        ({ world }) => world.rotate("receiver"),
      ]);
    if (deposit || action === "withdraw")
      changes.push([
        "screening refuses",
        "screening",
        ({ world, payer, recipient }) =>
          world.set({ refused: [deposit ? payer.wallet : recipient.wallet] }),
      ]);
    if (deposit)
      changes.push([
        "the wallet declines",
        "declined",
        ({ world }) => world.set({ declines: true }),
      ]);

    test.each(changes)(
      `${action} releases its notes when %s while proving`,
      async (_, reason, change) => {
        const ctx = await setup(action);
        const { app, world, quote, snapshot } = ctx;
        const before = await snapshot();
        await world.during("proving", async () => {
          const held = (await account(app)).payments;
          expect(held).toHaveLength(1);
          expect(held[0]).toMatchObject({ id, held: true });
          expect(held[0]?.notes).toHaveLength(
            deposit ? 0 : action === "merge" ? 2 : 1,
          );
          expect(await world.sendings()).toBe(before.sent);
          await change(ctx);
        });
        expect(await app.pay(await quote(), id)).toEqual({
          state: "untouched",
          reason,
        });
        await world.set({ unreachable: false });
        const after = await snapshot();
        expect(after).toEqual({
          ...before,
          account: { ...before.account, through: after.account.through },
          receiver: { ...before.receiver, through: after.receiver.through },
        });
      },
    );

    for (const [why, , change] of deposit ? [] : changes) {
      test(`${action} reports note-used first when ${why} while proving`, async () => {
        const ctx = await setup(action, [cost, cost], {
          settings: { picks: "largest" },
        });
        const { world, app, quote } = ctx;
        const second = await world.open("payer", "second");
        const offer = await quote();
        await world.during("proving", async () => {
          expect((await second.pay(offer, other)).state).toBe("moved");
          await change(ctx);
        });
        expect(await app.pay(offer, id)).toEqual({
          state: "untouched",
          reason: "note-used",
        });
      });
    }

    test(`${action} closed while proving sends nothing and frees the notes on restart`, async () => {
      const { world, before, restarted, order, answered } = await interrupt(
        action,
        "proving",
      );
      expect(await world.sendings()).toBe(before.sent);
      expect(await account(restarted)).toEqual(before.account);
      expect(
        (await restarted.pay(await quoted(restarted, order), other)).state,
      ).toBe("moved");
      expect(answered()).toBe(false);
    });

    test(`${action} closed after sending keeps the payment held across a restart`, async () => {
      const { world, before, restarted, answered } = await interrupt(
        action,
        "sent",
      );
      expect(await world.sendings()).toBe(before.sent + 1);
      expect((await account(restarted)).payments).toMatchObject([
        { id, held: true },
      ]);
      await world.wait(4n);
      expect((await account(restarted)).history).toEqual(
        before.account.history,
      );
      await world.wait(1n);
      const final = await account(restarted);
      expect(final.payments).toMatchObject([{ id, held: false }]);
      expect(final.history).toHaveLength(before.account.history.length + 1);
      expect(answered()).toBe(false);
    });

    async function afterSending(
      answer: "none" | "pending" | "failed",
      lands: bigint | null,
    ) {
      const { app, world, receiver, quote, snapshot, payer, recipient } =
        await setup(action);
      const offer = await quote();
      const before = await snapshot();
      await world.next({ answer, lands });
      expect(await app.pay(offer, id)).toEqual(
        answer === "none"
          ? { state: "unknown" }
          : { state: "pending", landBy: null },
      );
      expect(await world.sendings()).toBe(before.sent + 1);
      const held = (await account(app)).payments;
      expect(held).toMatchObject([{ id, held: true }]);
      expect(held[0]?.notes).toHaveLength(
        deposit ? 0 : action === "merge" ? 2 : 1,
      );
      await world.close(app);
      const restarted = await world.open("payer");
      async function unchanged(elapsed: bigint, payments = held) {
        const through = before.account.through + elapsed;
        expect(await account(restarted)).toEqual({
          ...before.account,
          through,
          payments,
        });
        expect(await account(receiver)).toEqual({
          ...before.receiver,
          through,
        });
        expect(await world.walletUnits(payer.wallet)).toBe(before.payer);
        expect(await world.walletUnits(recipient.wallet)).toBe(
          before.destination,
        );
      }
      await unchanged(0n);
      await world.wait(limit - 1n);
      await unchanged(limit - 1n);
      await world.wait(1n);
      return {
        world,
        restarted,
        offer,
        before,
        held: required(held[0]),
        unchanged,
        receiver,
        payer,
        recipient,
      };
    }

    const answers: [string, "none" | "pending"][] = [
      ["no answer", "none"],
      ["a pending answer", "pending"],
    ];
    test.each(answers)(
      `${action} gets %s after sending and never lands`,
      async (_, answer) => {
        const { world, restarted, unchanged, held } = await afterSending(
          answer,
          null,
        );
        await unchanged(limit);
        await world.set({ behind: 2n });
        await world.wait(1n);
        const released = [{ ...held, held: false }];
        expect((await account(restarted)).payments).toEqual(released);
        await unchanged(limit - 1n, released);
        await world.set({ behind: 0n });
        await unchanged(limit + 1n, released);
      },
    );

    test.each([...answers, ["a failure from the relayer", "failed"]] satisfies [
      string,
      "none" | "pending" | "failed",
    ][])(
      `${action} gets %s after sending and lands at the last slot`,
      async (_, answer) => {
        const {
          world,
          restarted,
          offer,
          before,
          held,
          receiver,
          payer,
          recipient,
        } = await afterSending(answer, limit);
        const final = await account(restarted);
        const received = await account(receiver);
        const entry = required(final.history[0]);
        expect(entry.slot).toBe(before.account.through + limit);
        expect(final.history.slice(1)).toEqual(before.account.history);
        expect(final.payments).toEqual([{ ...held, held: false }]);
        expect(ids(entry.spent)).toEqual(held.notes);
        expect(entry.received.map((n) => n.units)).toEqual(
          action === "merge" ? [offer.arrives.raw] : [],
        );
        expect(balance(final)).toBe(
          balance(before.account) -
            (deposit ? 0n : offer.leaves.raw) +
            (action === "merge" ? offer.arrives.raw : 0n),
        );
        expect(balance(received)).toBe(
          privateRecipient ? offer.arrives.raw : 0n,
        );
        expect(await world.walletUnits(payer.wallet)).toBe(
          before.payer - (deposit ? offer.leaves.raw : 0n),
        );
        expect(await world.walletUnits(recipient.wallet)).toBe(
          action === "withdraw" ? offer.arrives.raw : 0n,
        );
        expect(entry.public).toEqual(
          deposit
            ? {
                direction: "in",
                wallet: payer.wallet,
                token: world.token,
                units: offer.leaves.raw,
              }
            : action === "withdraw"
              ? {
                  direction: "out",
                  wallet: recipient.wallet,
                  token: world.token,
                  units: offer.arrives.raw,
                }
              : null,
        );
        expect(received.history).toMatchObject(
          privateRecipient
            ? [
                {
                  transaction: entry.transaction,
                  slot: entry.slot,
                  public: entry.public,
                  spent: [],
                  received: received.notes,
                  payer: null,
                },
              ]
            : [],
        );
      },
    );
  }

  test("waiting past landing at sent keeps the moved answer and never rewinds time", async () => {
    const { app, world, quote } = await setup();
    const start = (await account(app)).through;
    await world.next({ answer: "moved", lands: 1n });
    await world.during("sent", () => world.wait(2n));
    expect((await app.pay(await quote(), id)).state).toBe("moved");
    const view = await account(app);
    expect(view.history[0]?.slot).toBe(start + 1n);
    expect(view.through).toBe(start + 2n);
  });

  test("nothing lands in a slot that history has already covered", async () => {
    const { app, world, quote } = await setup();
    const offer = await quote();
    const covered = (await account(app)).through;
    await world.next({ answer: "pending", lands: 0n });
    await expect(app.pay(offer, id)).rejects.toThrow("Landing outside window");
    await world.next({ answer: "pending", lands: 1n });
    const again = await quote();
    expect((await app.pay(again, other)).state).toBe("pending");
    await world.wait(1n);
    const [first] = (await account(app)).history;
    expect(first?.slot).toBe(covered + 1n);
  });

  test("the rules name exactly what is paused", async () => {
    const { app, world } = await setup();
    const each = actions.map((action) => [action]);
    for (const paused of [...each, actions, []]) {
      await world.set({ paused });
      expect(required(await app.rules()).paused).toEqual(paused);
    }
  });

  test("a merge needs two free notes and something left after the fee", async () => {
    const offer = await (await setup("merge")).quote();
    for (const notes of [[], [cost]]) {
      const { refusal } = await setup("merge", notes);
      expect(await refusal(offer, { checkQuote: true })).toBe(
        "nothing-to-merge",
      );
    }
    for (const units of [74999n, 75000n]) {
      const { refusal } = await setup("merge", [75000n, units]);
      expect(await refusal(offer, { checkQuote: true })).toBe(
        "nothing-arrives",
      );
    }
    const { quote } = await setup("merge", [75000n, 75001n]);
    expect((await quote()).arrives.raw).toBe(1n);
  });

  test("a merge keeps its two notes when a third arrives while proving", async () => {
    const { world, app, quote } = await setup("merge");
    const before = await account(app);
    const offer = await quote();
    await world.during("proving", () =>
      world.arrive("payer", { units: 2n * cost }),
    );
    expect((await app.pay(offer, id)).state).toBe("moved");
    const view = await account(app);
    expect(view.history[0]).toMatchObject({
      spent: before.notes,
      received: [{ units: offer.arrives.raw }],
    });
    expect(balance(view)).toBe(2n * cost + offer.arrives.raw);
  });

  test("joining again adds SOL by default and never takes it away", async () => {
    const world = connect();
    const without = { units: 0n, sol: false };
    await world.join("payer", without);
    const app = await world.open("payer");
    await world.join("payer", without);
    expect(await app.register()).toEqual({
      state: "untouched",
      reason: "needs-sol",
    });
    await world.join("payer", { units: 0n });
    await world.join("payer", without);
    await register(app);
  });

  test("registering moves once and leaves no history", async () => {
    const world = connect();
    await world.join("payer", { units: 0n });
    const app = await world.open("payer");
    expect((await account(app)).registered).toBe(false);
    expect((await app.register()).state).toBe("moved");
    await world.during("proving", unexpectedProof);
    expect(await app.register()).toEqual({
      state: "untouched",
      reason: "already-registered",
    });
    expect(await world.sendings()).toBe(1);
    expect(await account(app)).toMatchObject({
      registered: true,
      history: [],
      payments: [],
    });
  });

  test("registration checks SOL and registration before decline, then availability", async () => {
    const { app, world } = await attempt("register");
    await world.join("empty", { units: 0n, sol: false });
    const empty = await world.open("empty");
    await register(app);
    await world.set({ declines: true, unreachable: true });
    expect(await empty.register()).toEqual({
      state: "untouched",
      reason: "needs-sol",
    });
    expect(await app.register()).toEqual({
      state: "untouched",
      reason: "already-registered",
    });
    await world.join("empty", { units: 0n });
    expect(await empty.register()).toEqual({
      state: "untouched",
      reason: "declined",
    });
  });

  test("other-notes on registration counts just one extra sending", async () => {
    const { app, world } = await attempt("register");
    await world.next({ answer: "moved", lands: 1n, again: "other-notes" });
    await register(app);
    expect(await world.sendings()).toBe(2);
    expect(await account(app)).toMatchObject({
      registered: true,
      history: [],
      payments: [],
    });
  });

  test("registering with no answer still works when it lands", async () => {
    const world = connect();
    await world.join("payer", { units: 0n });
    const app = await world.open("payer");
    await world.next({ answer: "none", lands: 300n });
    expect(await app.register()).toEqual({ state: "unknown" });
    await world.wait(299n);
    expect((await account(app)).registered).toBe(false);
    await world.wait(1n);
    expect((await account(app)).registered).toBe(true);
    await world.set({ behind: 1n });
    expect((await account(app)).registered).toBe(false);
  });

  for (const reason of ["needs-sol", "declined", "unavailable"]) {
    test(`registering stops before proving when ${reason}`, async () => {
      const world = connect();
      const { wallet } = await world.join("payer", {
        units: cost,
        sol: reason !== "needs-sol",
      });
      const app = await world.open("payer");
      const before = await account(app);
      await world.set({
        declines: reason === "declined",
        unreachable: reason === "unavailable",
      });
      await world.during("proving", unexpectedProof);
      expect(await app.register()).toEqual({ state: "untouched", reason });
      await world.set({ unreachable: false });
      expect(await world.sendings()).toBe(0);
      expect(await world.walletUnits(wallet)).toBe(cost);
      expect(await account(app)).toEqual(before);
    });
  }

  test.each(["declined", "unavailable", "already-registered"])(
    "registering stops when %s while proving",
    async (reason) => {
      const { world, app } = await attempt("register");
      const competing = reason === "already-registered";
      await world.during("proving", async () => {
        if (competing) await register(await world.open("payer", "second"));
        else
          await world.set({
            declines: reason === "declined",
            unreachable: reason === "unavailable",
          });
      });
      expect(await app.register()).toEqual({ state: "untouched", reason });
      expect(await world.sendings()).toBe(competing ? 1 : 0);
    },
  );

  test.each(["proving", "sent"] satisfies ("proving" | "sent")[])(
    "closing at %s while registering lets only a sent registration land",
    async (step) => {
      const { world, restarted, answered } = await interrupt("register", step);
      expect(await world.sendings()).toBe(step === "sent" ? 1 : 0);
      expect((await account(restarted)).registered).toBe(false);
      await world.wait(5n);
      expect((await account(restarted)).registered).toBe(step === "sent");
      expect(answered()).toBe(false);
    },
  );

  test("a second registration landing later stays pending and the first counts", async () => {
    const { app, world } = await attempt("register");
    const second = await world.open("payer", "second");
    await world.next({ answer: "moved", lands: 1n });
    await world.next({ answer: "moved", lands: 2n });
    await world.during("sent", async () => {
      expect(await second.register()).toEqual({
        state: "pending",
        landBy: null,
      });
    });
    await register(app);
    expect(await world.sendings()).toBe(2);
    await world.set({ behind: 1n });
    expect((await account(app)).registered).toBe(true);
  });

  test("the original deposit lands before its resend when the wallet covers only one", async () => {
    const { app, world, receiver, quote } = await setup("deposit", [], {
      wallet: 1_000000n,
    });
    const offer = await quote();
    const sent = await world.sendings();
    await world.next({ answer: "moved", lands: 1n, again: "other-notes" });
    expect((await app.pay(offer, id)).state).toBe("moved");
    expect(await world.sendings()).toBe(sent + 2);
    expect(balance(await account(receiver))).toBe(offer.arrives.raw);
  });

  test("two deposits compete for a wallet without reserving it", async () => {
    const { app, world, payer, receiver, quote } = await setup("deposit", [], {
      wallet: 1_000000n,
    });
    const offer = await quote();
    const sent = await world.sendings();
    await world.next({ answer: "none", lands: 5n });
    expect(await app.pay(offer, id)).toEqual({ state: "unknown" });
    expect(await app.pay(offer, other)).toEqual({
      state: "pending",
      landBy: null,
    });
    expect(await world.sendings()).toBe(sent + 2);
    expect(await world.walletUnits(payer.wallet)).toBe(0n);
    expect(balance(await account(receiver))).toBe(offer.arrives.raw);
    expect((await account(app)).payments).toEqual([
      { id, notes: [], held: false },
      { id: other, notes: [], held: true },
    ]);
  });

  for (const action of actions) {
    const funds =
      action === "merge" ? [cost, cost, cost, cost, cost, cost] : [cost, cost];

    test(`with parallel off only a sent ${action} blocks across computers`, async () => {
      const { world, app, quote, recipient } = await setup(action, funds, {
        settings: { parallel: false },
      });
      const tab = await world.open("payer");
      const second = await world.open("payer", "second");
      const deposit = await quoted(app, {
        action: "deposit",
        to: recipient.address,
        amount: usdcUnits(1_000000n),
      });
      const pending = await quote();
      const busy = { state: "untouched", reason: "busy" };
      const sent = await world.sendings();
      await world.next({ answer: "pending", lands: null });
      await world.during("proving", async () => {
        expect(await tab.pay(pending, other)).toEqual(busy);
        expect((await second.pay(pending, other)).state).toBe("pending");
      });
      expect(await app.pay(deposit, id)).toEqual(busy);
      expect((await account(app)).payments).toEqual([]);
      for (const device of [app, second])
        expect(await device.pay(deposit, id)).toEqual(busy);
      expect(await world.sendings()).toBe(sent + 1);
    });

    test(`the same ${action} quote and ID paid twice can land twice`, async () => {
      const { world, app, quote } = await setup(action, funds);
      const offer = await quote();
      const before = await world.sendings();
      await world.next({ answer: "pending", lands: 5n });
      expect((await app.pay(offer, id)).state).toBe("pending");
      expect((await app.pay(offer, id)).state).toBe("moved");
      expect(await world.sendings()).toBe(before + 2);
      const view = await account(app);
      expect(view.history).toHaveLength(funds.length + 2);
      expect(view.payments).toMatchObject([
        { id, held: false },
        { id, held: false },
      ]);
    });

    test.each(["same-notes", "other-notes"] satisfies (
      "same-notes" | "other-notes"
    )[])(
      `${action} sent again below us with %s counts both sendings`,
      async (again) => {
        const { world, app, receiver, quote } = await setup(action, funds);
        const offer = await quote();
        const before = await world.sendings();
        const start = await account(app);
        await world.next({ answer: "pending", lands: 2n, again });
        expect((await app.pay(offer, id)).state).toBe("pending");
        await world.wait(1n);
        expect((await account(app)).history).toEqual(start.history);
        await world.wait(1n);
        expect(await world.sendings()).toBe(before + 2);
        const count = again === "same-notes" ? 1 : 2;
        const view = await account(app);
        expect(view.history).toHaveLength(funds.length + count);
        expect(view.history.slice(0, count).map((entry) => entry.slot)).toEqual(
          Array<bigint>(count).fill(start.through + 2n),
        );
        const spent = view.history.flatMap((entry) => ids(entry.spent));
        expect(new Set(spent).size).toBe(spent.length);
        const arrives =
          action === "send" || action === "deposit"
            ? offer.arrives.raw * BigInt(count)
            : 0n;
        expect(balance(await account(receiver))).toBe(arrives);
      },
    );
  }

  test("a moved answer includes the landing of a resend with other notes", async () => {
    const { world, app, receiver, quote } = await setup();
    const offer = await quote();
    await world.next({ answer: "moved", lands: 1n, again: "other-notes" });
    expect((await app.pay(offer, id)).state).toBe("moved");
    expect(balance(await account(receiver))).toBe(2n * offer.arrives.raw);
  });

  test("the first merge lands and costs its fee even when the next gets no answer", async () => {
    const { world, app, quote, refusal } = await setup("merge", [
      cost,
      cost,
      cost,
      cost,
      cost,
    ]);
    const first = await quote();
    expect(first.leaves.raw).toBe(3n * cost);
    expect((await app.pay(first, id)).state).toBe("moved");
    expect(await refusal(first)).toBe("terms-changed");
    await world.next({ answer: "none", lands: null });
    expect(await app.pay(await quote(), other)).toEqual({ state: "unknown" });
    expect(await refusal(first)).toBe("busy");
    const final = await account(app);
    expect(balance(final)).toBe(5n * cost - 150000n);
    expect(final.payments).toMatchObject([
      { id, held: false },
      { id: other, held: true },
    ]);
  });

  for (const action of ["send", "withdraw", "merge"] satisfies Action[]) {
    const funds = action === "merge" ? [cost, cost] : [cost];

    test(`${action} can use its notes again only once it can no longer land`, async () => {
      const { app, world, quote, order } = await setup(action, funds);
      await world.next({ answer: "none", lands: null });
      expect(await app.pay(await quote(), id)).toEqual({ state: "unknown" });
      await world.wait(windows[action]);
      expect(await app.quote(order)).toBe("busy");
      await world.wait(1n);
      expect((await app.pay(await quote(), other)).state).toBe("moved");
    });

    test(`${action} moves even when the wallet declines`, async () => {
      const { app, world, quote } = await setup(action);
      await world.set({ declines: true });
      expect((await app.pay(await quote(), id)).state).toBe("moved");
    });

    test(`${action} rejects a repeat with other notes when there are none`, async () => {
      const { app, world, quote } = await setup(action, funds);
      await world.next({ answer: "moved", lands: 1n, again: "other-notes" });
      await expect(app.pay(await quote(), id)).rejects.toThrow(
        "No other notes",
      );
    });

    test(`${action} stays held in a second tab opened while proving`, async () => {
      const { app, world, quote, order } = await setup(action, funds);
      const notes = ids((await account(app)).notes);
      await world.during("proving", async () => {
        const tab = await world.open("payer");
        expect((await account(tab)).payments).toEqual([
          { id, notes, held: true },
        ]);
        expect(await tab.quote(order)).toBe("busy");
      });
      expect((await app.pay(await quote(), id)).state).toBe("moved");
      expect((await account(app)).payments).toEqual([
        { id, notes, held: false },
      ]);
    });

    test(`${action} stops when another computer uses its notes while proving`, async () => {
      const { app, world, quote } = await setup(action, [cost, cost], {
        settings: { picks: "largest" },
      });
      const second = await world.open("payer", "second");
      const offer = await quote();
      const sent = await world.sendings();
      await world.during("proving", async () => {
        expect((await second.pay(offer, other)).state).toBe("moved");
        expect((await account(app)).payments[0]?.held).toBe(false);
      });
      expect(await app.pay(offer, id)).toEqual({
        state: "untouched",
        reason: "note-used",
      });
      expect((await account(app)).payments).toEqual([]);
      expect(await world.sendings()).toBe(sent + 1);
    });

    test(`${action} never substitutes other notes when a held note closes while proving`, async () => {
      const { world, app, quote } = await setup(action, [cost, cost]);
      const before = await account(app);
      await world.arrive("payer", {
        units: 2n * cost,
        closes: before.through + 1n,
      });
      const sent = await world.sendings();
      await world.during("proving", () => world.wait(1n));
      expect(await app.pay(await quote(), id)).toEqual({
        state: "untouched",
        reason: action === "merge" ? "nothing-to-merge" : "not-enough",
      });
      expect((await account(app)).payments).toEqual([]);
      expect(await world.sendings()).toBe(sent);
    });

    test(`${action} lands nothing if one note closes after sending and before landing`, async () => {
      const { world, app, quote, snapshot } = await setup(action, [600000n]);
      const start = (await account(app)).through;
      await world.arrive("payer", { units: 550000n, closes: start + 1n });
      const before = await snapshot();
      await world.next({ answer: "moved", lands: 2n });
      expect(await app.pay(await quote(), id)).toEqual({
        state: "pending",
        landBy: null,
      });
      expect(await snapshot()).toEqual({
        ...before,
        sent: before.sent + 1,
        account: {
          ...before.account,
          through: start + 2n,
          payments: [{ id, notes: ids(before.account.notes), held: true }],
        },
        receiver: { ...before.receiver, through: start + 2n },
      });
    });

    test(`${action} with history behind can pick a used note but cannot send it`, async () => {
      const { world, app, quote, refusal } = await setup(action, [cost, cost], {
        settings: { picks: "largest" },
      });
      const second = await world.open("payer", "second");
      const offer = await quote();
      const before = await account(app);
      expect((await second.pay(offer, other)).state).toBe("moved");
      await world.set({ behind: 5n });
      expect(await account(app)).toEqual(before);
      const paying = await account(second);
      expect(paying.payments).toMatchObject([{ id: other, held: false }]);
      expect(paying.notes).toEqual(before.notes);
      expect(paying.history).toEqual(before.history);
      expect(await second.pay(await quoted(second, offer.order), id)).toEqual({
        state: "untouched",
        reason: "note-used",
      });
      expect(await account(second)).toEqual(paying);
      expect(await quote()).toEqual({ ...offer, expires: offer.expires + 5n });
      expect(await refusal(offer)).toBe("note-used");
      await world.set({ behind: 0n });
      expect((await account(second)).payments[0]?.held).toBe(false);
      expect((await account(app)).history).toHaveLength(
        before.history.length + 1,
      );
    });

    test(`${action} refused as busy in another tab can still land after a relayer reports failure`, async () => {
      const { world, app, quote, refusal } = await setup(action, funds, {
        settings: { landBy: "with-answer" },
      });
      const tab = await world.open("payer");
      const offer = await quote();
      const start = await account(app);
      const landBy = start.through + windows[action];
      await world.next({ answer: "failed", lands: windows[action] });
      expect(await tab.pay(offer, id)).toEqual({ state: "pending", landBy });
      expect((await account(app)).payments).toMatchObject([{ id, held: true }]);
      expect(await refusal(offer, { checkQuote: true })).toBe("busy");
      await world.wait(windows[action]);
      const final = await account(app);
      expect(final.history).toHaveLength(start.history.length + 1);
      expect(final.history[0]?.slot).toBe(landBy);
    });
  }

  test("using only the second held note on another computer stops a send while proving", async () => {
    const { app, world, quote, recipient } = await setup(
      "send",
      [cost + 1n, cost],
      { settings: { picks: "largest" } },
    );
    const second = await world.open("payer", "second");
    const smaller = await quote();
    await world.next({ answer: "pending", lands: null });
    expect((await second.pay(smaller, other)).state).toBe("pending");
    const offer = await quoted(app, {
      action: "send",
      amount: usdcUnits(2_000000n),
      to: recipient.address,
    });
    const sent = await world.sendings();
    await world.during("proving", async () => {
      const held = required((await account(app)).payments[0]);
      expect(held.notes).toHaveLength(2);
      expect((await second.pay(smaller, other)).state).toBe("moved");
      expect(ids((await account(app)).notes)).toEqual([held.notes[0]]);
    });
    expect(await app.pay(offer, id)).toEqual({
      state: "untouched",
      reason: "note-used",
    });
    expect((await account(app)).payments).toEqual([]);
    expect(await world.sendings()).toBe(sent + 1);
  });

  test("unreachable history and rules give no answer", async () => {
    const { world, app } = await setup();
    await world.set({ unreachable: true });
    expect(await app.account()).toBeNull();
    expect(await app.rules()).toBeNull();
  });

  test.each([
    { token: "fake" },
    { network: "testnet" },
    { zone: 1 },
    { opens: 1011n },
    { closes: 1010n },
    { owner: "someone-else" },
    { units: -1n },
    { units: 1n << 64n },
  ])("an arriving note with %o is not usable", async (change) => {
    const { world, app, order } = await setup("send", []);
    await world.arrive("payer", change);
    const view = await account(app);
    const note = required(view.notes[0]);
    expect(note).toMatchObject(change);
    expect(view.history[0]?.received).toEqual([note]);
    expect(
      noteValue(
        note,
        { owner: app.address, network: world.network, token: world.token },
        view.through,
      ),
    ).toBeNull();
    expect(await app.quote(order)).toBe("not-enough");
  });

  test("an arriving note too small to withdraw alone still counts", async () => {
    const { world, app } = await setup("send", []);
    const rules = required(await app.rules());
    for (const units of [151003n, 151004n, 151005n]) {
      await world.arrive("payer", { units });
      const view = await account(app);
      const note = required(view.history[0]?.received[0]);
      const value = noteValue(
        note,
        { owner: app.address, network: world.network, token: world.token },
        view.through,
      );
      expect(value).toEqual(usdcUnits(units));
      expect(canWithdrawAlone(required(value), rules.withdraw)).toBe(
        units >= 151004n,
      );
    }
    expect(balance(await account(app))).toBe(453012n);
  });

  test.each([0n, 1n])(
    "a request is paid by one incoming entry covering its amount with %s extra units",
    async (extra) => {
      const { world, app, quote, payer } = await setup("send", [2n * cost], {
        settings: { messages: "all" },
      });
      const request = { id, amount: usdcUnits(cost) };
      const mine = {
        owner: app.address,
        network: world.network,
        token: world.token,
      };
      function paid(view: Account) {
        return view.history.some(
          (entry) =>
            entry.spent.length === 0 &&
            entry.public?.wallet !== payer.wallet &&
            entry.message !== null &&
            readMessage(entry.message).id === request.id &&
            entry.received.reduce(
              (sum, note) =>
                sum + (noteValue(note, mine, view.through)?.raw ?? 0n),
              0n,
            ) >= request.amount.raw,
        );
      }

      expect((await app.pay(await quote(), id)).state).toBe("moved");
      const sent = await account(app);
      expect(sent.history[0]).toMatchObject({
        spent: [{ units: 2n * cost }],
        received: [{ units: cost }],
        message: packMessage(id),
      });
      expect(paid(sent)).toBe(false);
      const deposit = await quoted(app, {
        action: "deposit",
        amount: usdcUnits(cost + 150000n),
        to: app.address,
      });
      expect((await app.pay(deposit, id)).state).toBe("moved");
      const own = await account(app);
      expect(own.history[0]).toMatchObject({
        public: { wallet: payer.wallet },
        received: [{ units: cost }],
        message: packMessage(id),
      });
      expect(paid(own)).toBe(false);
      let history = own.history;
      for (const [paymentId, token, units, expected] of [
        [id, world.token, cost - 1n, false],
        [id, world.token, cost - 1n, false],
        [id, "fake", cost, false],
        [other, world.token, cost, false],
        [id, world.token, cost + extra, true],
      ] satisfies [PaymentId, string, bigint, boolean][]) {
        const bytes = packMessage(paymentId);
        if (typeof bytes === "string") throw new Error(bytes);
        await world.arrive("payer", { token, units }, bytes);
        const view = await account(app);
        expect(view.history[0]).toMatchObject({
          spent: [],
          received: [{ ...mine, token, units }],
          message: bytes,
        });
        expect(view.history.slice(1)).toEqual(history);
        expect(paid(view)).toBe(expected);
        history = view.history;
      }
    },
  );

  test("two tabs can both send with other notes during proving", async () => {
    const { world, app, quote, receiver } = await setup();
    const tab = await world.open("payer");
    const offer = await quote();
    const sent = await world.sendings();
    await world.during("proving", async () => {
      expect((await tab.pay(offer, other)).state).toBe("moved");
    });
    expect((await app.pay(offer, id)).state).toBe("moved");
    expect(await world.sendings()).toBe(sent + 2);
    expect(balance(await account(receiver))).toBe(2n * offer.arrives.raw);
    expect(await account(tab)).toEqual(await account(app));
  });

  test("two computers sending the same notes in the same slot land only the first", async () => {
    const { world, app, quote, receiver } = await setup("send", [cost, cost], {
      settings: { picks: "largest" },
    });
    const second = await world.open("payer", "second");
    const offer = await quote();
    const sent = await world.sendings();
    await world.next({ answer: "pending", lands: 5n });
    expect((await app.pay(offer, id)).state).toBe("pending");
    expect((await account(second)).payments).toEqual([]);
    expect((await second.pay(offer, other)).state).toBe("pending");
    expect(await world.sendings()).toBe(sent + 2);
    const first = await account(app);
    const later = await account(second);
    expect(first.payments[0]?.notes).toEqual(later.payments[0]?.notes);
    expect(first.payments[0]?.held).toBe(false);
    expect(later.payments[0]?.held).toBe(false);
    expect(balance(await account(receiver))).toBe(offer.arrives.raw);
    expect(first.history[0]?.message).toEqual(packMessage(id));
  });

  test("an earlier try spending one of several notes prevents the whole payment from landing", async () => {
    const { world, app, receiver, quote, recipient } = await setup("send", [
      600000n,
      550000n,
    ]);
    const second = await world.open("payer", "second");
    const offer = await quote();
    const smaller = await quoted(second, {
      action: "withdraw",
      amount: usdcUnits(450000n),
      to: recipient.wallet,
    });
    const before = await account(app);
    await world.next({ answer: "none", lands: 2n });
    expect(await second.pay(smaller, other)).toEqual({ state: "unknown" });
    expect((await app.pay(offer, id)).state).toBe("pending");
    const after = await account(app);
    expect(after.through).toBe(before.through + 5n);
    expect(after.payments[0]?.held).toBe(false);
    expect(balance(after)).toBe(550000n);
    expect((await account(receiver)).history).toEqual([]);
    expect(await world.walletUnits(recipient.wallet)).toBe(smaller.arrives.raw);
  });

  test("a refusal after proving leaves the largest note fresh", async () => {
    const { app, world, quote, refusal } = await setup("send", [
      cost + 1n,
      cost,
    ]);
    await world.during("proving", () => world.rotate("receiver"));
    expect(await refusal(await quote())).toBe("recipient-changed");
    expect((await app.pay(await quote(), other)).state).toBe("moved");
    expect((await account(app)).history[0]?.spent[0]?.units).toBe(cost + 1n);
  });

  test("fresh selection skips notes another computer is using in a proof", async () => {
    const { world, app, quote } = await setup("send", [cost + 1n, cost], {
      settings: { picks: "fresh" },
    });
    const second = await world.open("payer", "second");
    const offer = await quote();
    await world.during("proving", async () => {
      expect((await second.pay(offer, other)).state).toBe("moved");
    });
    expect((await app.pay(offer, id)).state).toBe("moved");
  });

  test("two computers prefer different notes by default and both land", async () => {
    const { world, app, quote, receiver } = await setup("send", [
      cost + 1n,
      cost,
    ]);
    const second = await world.open("payer", "second");
    const offer = await quote();
    await world.next({ answer: "pending", lands: 5n });
    expect((await app.pay(offer, id)).state).toBe("pending");
    expect((await second.pay(offer, other)).state).toBe("moved");
    expect((await account(app)).payments[0]?.notes).not.toEqual(
      (await account(second)).payments[0]?.notes,
    );
    expect(balance(await account(receiver))).toBe(2n * offer.arrives.raw);
  });

  test("a merge prefers two fresh notes and falls back to all three when only one is fresh", async () => {
    const { app, world, quote } = await setup("send", [cost, cost, cost]);
    const second = await world.open("payer", "second");
    for (const count of [2n, 3n]) {
      await world.next({ answer: "none", lands: null });
      expect((await app.pay(await quote(), id)).state).toBe("unknown");
      const merge = await quoted(second, { action: "merge" });
      expect(merge.leaves.raw).toBe(count * cost);
    }
  });

  test.each([1n, 75000n])(
    "a merge includes a released note if two fresh notes of %s leave nothing after fees",
    async (units) => {
      const { app, world, quote } = await setup("send", [cost, units, units]);
      await world.next({ answer: "none", lands: null });
      expect((await app.pay(await quote(), id)).state).toBe("unknown");
      const merge = { action: "merge" } satisfies Order;
      expect(await app.quote(merge)).toBe("nothing-arrives");
      await world.wait(windows.send + 1n);
      expect((await quoted(app, merge)).leaves.raw).toBe(cost + 2n * units);
    },
  );

  async function withReleasedNote(fresh: bigint[]) {
    const ctx = await setup("send", [cost, ...fresh]);
    await ctx.world.next({ answer: "none", lands: null });
    expect((await ctx.app.pay(await ctx.quote(), id)).state).toBe("unknown");
    await ctx.world.wait(windows.send + 1n);
    return ctx;
  }

  test.each([1n, 2n])(
    "a merge uses the released note only when its fee of %s consumes both fresh units",
    async (fee) => {
      const { app, world } = await withReleasedNote([1n, 1n]);
      await world.set({ terms: { merge: { relayerFee: usdcUnits(fee) } } });
      const merge = await quoted(app, { action: "merge" });
      expect((await app.pay(merge, other)).state).toBe("moved");
      expect(
        (await account(app)).history[0]?.spent.map((n) => n.units),
      ).toEqual(fee === 1n ? [1n, 1n] : [cost, 1n, 1n]);
    },
  );

  test("a send takes fresh notes even when their sum equals the merge fee", async () => {
    const fresh = [600000n, 550000n];
    const { app, world, quote } = await withReleasedNote(fresh);
    await world.set({ terms: { merge: { relayerFee: usdcUnits(cost) } } });
    expect((await app.pay(await quote(), other)).state).toBe("moved");
    expect((await account(app)).history[0]?.spent.map((n) => n.units)).toEqual(
      fresh,
    );
  });

  test("fresh selection avoids an unrecorded resend before it lands", async () => {
    const { world, app, quote, receiver } = await setup("send", [
      cost,
      cost,
      cost,
    ]);
    const offer = await quote();
    await world.next({ answer: "pending", lands: 5n, again: "other-notes" });
    expect((await app.pay(offer, id)).state).toBe("pending");
    expect((await app.pay(offer, other)).state).toBe("moved");
    expect(balance(await account(receiver))).toBe(3n * offer.arrives.raw);
  });

  test("a lost payment never lands when another computer used its notes for something else", async () => {
    const { world, app, quote, receiver, recipient } = await setup(
      "send",
      [cost],
      {
        settings: { picks: "largest" },
      },
    );
    const second = await world.open("payer", "second");
    await world.next({ answer: "none", lands: windows.send });
    expect(await app.pay(await quote(), id)).toEqual({ state: "unknown" });
    const withdrawal = await quoted(second, {
      action: "withdraw",
      to: recipient.wallet,
      amount: usdcUnits(1_000000n),
    });
    expect((await second.pay(withdrawal, other)).state).toBe("moved");
    await world.set({ behind: 1n });
    const stale = await account(app);
    expect(stale.payments[0]?.held).toBe(false);
    expect(stale.notes).toHaveLength(1);
    await world.set({ behind: 0n });
    await world.wait(windows.send);
    const view = await account(app);
    expect(view.history).toHaveLength(2);
    const entry = required(view.history[0]);
    expect(ids(entry.spent)).toEqual(view.payments[0]?.notes);
    expect(entry.public).toMatchObject({
      direction: "out",
      wallet: recipient.wallet,
    });
    expect(entry.message).toBeNull();
    expect((await account(receiver)).history).toEqual([]);
  });

  test.each(["withdraw", "deposit"] satisfies Action[])(
    "two equal lost %s payments with one landing can only be told apart by held notes",
    async (action) => {
      const { world, app, quote } = await setup(action);
      const offer = await quote();
      await world.next({ answer: "none", lands: null });
      await world.next({ answer: "none", lands: 1n });
      expect(await app.pay(offer, id)).toEqual({ state: "unknown" });
      expect(await app.pay(offer, other)).toEqual({ state: "unknown" });
      await world.wait(windows[action] + 1n);
      const view = await account(app);
      expect(view.payments).toMatchObject([
        { id, held: false },
        { id: other, held: false },
      ]);
      expect(view.history).toHaveLength(3);
      const entry = required(view.history[0]);
      expect(entry.message).toBeNull();
      const matches = view.payments.filter((p) =>
        p.notes.every((key) => ids(entry.spent).includes(key)),
      );
      expect(matches.map((p) => p.id)).toEqual(
        action === "withdraw" ? [other] : [id, other],
      );
    },
  );

  test("more than a hundred payments appear once each, newest first, even on a new computer", async () => {
    const { world, app, quote, receiver } = await setup("send", [101n * cost]);
    const transactions: string[] = [];
    for (let i = 0; i < 101; i++) {
      const result = await app.pay(await quote(), id);
      if (result.state !== "moved") throw new Error(result.state);
      transactions.unshift(result.transaction);
    }
    expect(new Set(transactions).size).toBe(101);
    for (const reader of [receiver, await world.open("receiver", "second")]) {
      const view = await account(reader);
      expect(view.history.map((e) => e.transaction)).toEqual(transactions);
      expect(view.notes).toHaveLength(101);
    }
    const fresh = await account(await world.open("payer", "second"));
    expect(fresh.payments).toEqual([]);
    expect(fresh.history).toEqual((await account(app)).history);
  });
});
