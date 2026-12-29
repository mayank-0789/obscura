import {
  canWithdrawAlone,
  payment,
  type Usdc,
  usdcUnits,
} from "@obscura/money";
import {
  type Account,
  type Action,
  type Order,
  packMessage,
  type PaymentId,
  type Quote,
  quoteMatches,
  readMessage,
  type Result,
  type Rules,
  type Umbra,
} from "@obscura/umbra";
import * as fc from "fast-check";
import { expect, test } from "vitest";
import { type Fate, pretendUmbra, type Settings } from "./pretend-umbra.ts";

const windows = {
  register: 300n,
  deposit: 300n,
  send: 4200n,
  withdraw: 20000n,
  merge: 20000n,
};
const actions = ["deposit", "send", "withdraw", "merge"] satisfies Action[];
const deadlines = [
  "before",
  "with-answer",
  "never",
] satisfies Settings["landBy"][];
const cost = 1_150000n;
const spendQuoteLifetime = 280n;
const runs = { numRuns: 10000 };
const selections = ["fresh", "largest"] satisfies Settings["picks"][];
const picks = fc.constantFrom(...selections);

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing value");
  return value;
}

async function account(app: Umbra) {
  return required(await app.account());
}

function sum(notes: Account["notes"]) {
  return notes.reduce((total, note) => total + note.units, 0n);
}

function balance(view: Account) {
  return sum(view.notes);
}

async function quoted(app: Umbra, order: Order) {
  const quote = await app.quote(order);
  if (typeof quote === "string") throw new Error(quote);
  return quote;
}

async function setup(
  settings: Partial<Settings> = {},
  notes = [cost, cost],
  units = 100_000000n,
) {
  const world = pretendUmbra(settings);
  const payer = await world.join("payer", { units });
  const recipient = await world.join("receiver", { units: 0n });
  const app = await world.open("payer");
  const receiver = await world.open("receiver");
  for (const tab of [app, receiver]) {
    if ((await tab.register()).state !== "moved")
      throw new Error("Registration failed");
  }
  for (const value of notes) await world.arrive("payer", { units: value });
  function order(action: Action, raw = 1_000000n): Order {
    return action === "merge"
      ? { action }
      : {
          action,
          amount: usdcUnits(raw),
          to: action === "withdraw" ? recipient.wallet : recipient.address,
        };
  }
  return { world, payer, recipient, app, receiver, order };
}

test.each(actions)(
  "a %s quote with an altered deadline is refused, and an older valid one isn't",
  async (action) => {
    for (const landBy of deadlines) {
      const { world, app, order } = await setup({ landBy }, [
        cost,
        cost,
        cost,
        cost,
        cost,
      ]);
      const offer = await quoted(app, order(action));
      const last = offer.expires + windows[action];
      const altered = [
        { landBy: offer.expires },
        { landBy: last - 1n },
        { landBy: last + 1n },
        { landBy: offer.landBy === null ? last : null },
        { expires: offer.expires + 1n },
        {
          expires: offer.expires - 1n,
          landBy: offer.landBy === null ? null : last - 1n,
        },
      ];
      for (const change of altered)
        expect(
          await app.pay({ ...offer, ...change }, crypto.randomUUID()),
        ).toEqual({ state: "untouched", reason: "terms-changed" });
      await world.wait(17n);
      const { order: wanted, ...rest } = offer;
      const reordered = { ...rest, order: wanted };
      expect((await app.pay(reordered, crypto.randomUUID())).state).toBe(
        "moved",
      );
      await world.join("neighbour", { units: 100_000000n });
      const neighbour = await world.open("neighbour");
      await neighbour.register();
      for (let i = 0; i < 3; i++)
        await world.arrive("neighbour", { units: cost });
      const second = await quoted(app, order(action));
      const later = second.expires - required(await app.rules()).slot + 1n;
      await world.wait(later);
      await neighbour.quote(order(action));
      const extended = {
        ...second,
        expires: second.expires + later,
        landBy: second.landBy === null ? null : second.landBy + later,
      };
      for (const [quote, reason] of [
        [second, "quote-expired"],
        [extended, "terms-changed"],
      ] as const)
        expect(await app.pay(quote, crypto.randomUUID())).toEqual({
          state: "untouched",
          reason,
        });
    }
  },
);

test("closing a tab gives back its own unsent money, and nothing else", async () => {
  const { world, app, order } = await setup({}, [cost, cost, cost]);
  const [second, idle] = [await world.open("payer"), await world.open("payer")];
  const [sent, unsent] = [crypto.randomUUID(), crypto.randomUUID()];
  await world.next({ answer: "pending", lands: null });
  await second.pay(await quoted(second, order("send")), sent);
  const held = async () =>
    (await account(second)).payments
      .filter((entry) => entry.held)
      .map((entry) => entry.id);
  const closed = Promise.withResolvers<void>();
  await world.during("proving", async () => {
    await world.close(idle);
    expect(await held()).toEqual([sent, unsent]);
    await world.close(app);
    closed.resolve();
  });
  void app.pay(await quoted(app, order("send")), unsent);
  await closed.promise;
  expect(await held()).toEqual([sent]);
  expect(typeof (await second.quote(order("send", 2_000000n)))).toBe("object");
});

const largest = 2n ** 64n - 1n;
test("a sum that stops fitting is refused, also while proving, and the money is free again", async () => {
  const { world, app, order } = await setup({}, [largest]);
  await world.set({ terms: { send: { rate: 0n } } });
  const fee = required(await app.rules()).send.relayerFee.raw;
  const wanted = order("send", largest - fee);
  const offer = await quoted(app, wanted);
  expect(offer.leaves.raw).toBe(largest);
  await world.during("proving", () =>
    world.set({ terms: { send: { relayerFee: usdcUnits(fee + 1n) } } }),
  );
  expect((await app.pay(offer, crypto.randomUUID())).state).toBe("untouched");
  const view = await account(app);
  expect(balance(view)).toBe(largest);
  expect(view.payments.some((entry) => entry.held)).toBe(false);
  expect(await app.quote(wanted)).toBe("not-enough");
  const merging = await setup({}, [largest, 1n]);
  expect(await merging.app.quote(merging.order("merge"))).toBe("not-enough");
});

test("the books keep the fee of the quote, whatever happens to it later", async () => {
  const { world, app, receiver, order } = await setup();
  const before = await world.total();
  const fee = Object.assign({}, usdcUnits(150000n));
  await world.set({ terms: { send: { relayerFee: fee } } });
  Object.assign(fee, { raw: 1n });
  const offer = await quoted(app, order("send"));
  expect(offer.relayerFee.raw).toBe(150000n);
  await world.next({ answer: "pending", lands: 5n });
  await app.pay(offer, crypto.randomUUID());
  await world.set({
    terms: { send: { relayerFee: usdcUnits(900000n), rate: 77n } },
  });
  await world.wait(5n);
  expect(balance(await account(receiver))).toBe(offer.arrives.raw);
  expect(balance(await account(app))).toBe(2n * cost - offer.leaves.raw);
  expect(await world.total()).toBe(before);
});

function alter(value: unknown) {
  if (typeof value !== "object" || value === null) return;
  for (const [key, inner] of Object.entries(value)) {
    alter(inner);
    if (typeof inner === "bigint") Reflect.set(value, key, inner + 1n);
    if (typeof inner === "boolean") Reflect.set(value, key, !inner);
    if (typeof inner === "string") Reflect.set(value, key, inner + "x");
  }
}

test("orders, fees, planned landings and messages stay as they were handed in", async () => {
  const { world, app, receiver, order } = await setup();
  const wanted = order("send");
  const agreed = structuredClone([wanted, await app.rules()]);
  alter(await quoted(app, wanted));
  expect([wanted, await app.rules()]).toEqual(agreed);

  const fate = { answer: "pending", lands: 5n } as const;
  await world.next(fate);
  alter(fate);
  const offer = await quoted(app, wanted);
  await app.pay(offer, crypto.randomUUID());
  await world.wait(5n);
  expect(balance(await account(receiver))).toBe(offer.arrives.raw);

  const message = new Uint8Array([1, 2, 3]);
  await world.arrive("receiver", { units: 1n }, message);
  message.fill(9);
  const { history } = await account(receiver);
  expect(history.map((entry) => entry.message)).toContainEqual(
    new Uint8Array([1, 2, 3]),
  );
});

test("nothing handed in or out can change the books afterwards", async () => {
  const { world, app, receiver, order } = await setup();
  const offer = await quoted(app, order("send"));
  const { arrives } = structuredClone(offer);
  await world.during("proving", () => alter(offer));
  expect((await app.pay(offer, crypto.randomUUID())).state).toBe("moved");
  expect(balance(await account(receiver))).toBe(arrives.raw);
  for (const read of [async () => account(app), async () => app.rules()]) {
    const agreed = structuredClone(await read());
    alter(await read());
    expect(await read()).toEqual(agreed);
  }
});

for (const landBy of deadlines) {
  for (const action of actions) {
    test(`${action} discloses the exact last landing slot with landBy ${landBy}`, async () => {
      const { world, app, order } = await setup({ landBy });
      const offer = await quoted(app, order(action));
      expect(offer.landBy).toBe(
        landBy === "before" ? offer.expires + windows[action] : null,
      );
      const start = required(await app.rules()).slot;
      await world.during("proving", () => world.wait(17n));
      await world.next({ answer: "pending", lands: null });
      expect(await app.pay(offer, crypto.randomUUID())).toEqual({
        state: "pending",
        landBy: landBy === "never" ? null : start + 17n + windows[action],
      });
    });
  }

  test(`registration discloses its last landing slot with landBy ${landBy}`, async () => {
    const world = pretendUmbra({ landBy });
    await world.join("payer", { units: 0n });
    const app = await world.open("payer");
    await world.during("proving", () => world.wait(17n));
    const start = required(await app.rules()).slot;
    await world.next({ answer: "pending", lands: null });
    expect(await app.register()).toEqual({
      state: "pending",
      landBy: landBy === "never" ? null : start + 17n + windows.register,
    });
  });
}

for (const messages of ["sends", "all"] satisfies Settings["messages"][]) {
  for (const action of actions) {
    test(`${action} records the allowed message with messages set to ${messages}`, async () => {
      const { app, receiver, order } = await setup({ messages });
      const offer = await quoted(app, order(action));
      const id = crypto.randomUUID();
      const text =
        messages === "all" || action === "send" ? "receipt" : undefined;
      expect((await app.pay(offer, id, text)).state).toBe("moved");
      const readers =
        action === "deposit" || action === "send" ? [app, receiver] : [app];
      for (const reader of readers) {
        expect((await account(reader)).history[0]?.message).toEqual(
          text === undefined ? null : packMessage(id, text),
        );
      }
    });
  }
}

for (const showsPayer of [true, false]) {
  test(`showsPayer ${showsPayer} controls private sends while deposits reveal only the wallet`, async () => {
    const { app, receiver, payer, order } = await setup({ showsPayer });
    for (const action of ["send", "deposit"] satisfies Action[]) {
      const offer = await quoted(app, order(action));
      expect((await app.pay(offer, crypto.randomUUID())).state).toBe("moved");
      expect((await account(receiver)).history[0]).toMatchObject({
        payer: action === "send" && showsPayer ? payer.address : null,
        public:
          action === "deposit"
            ? { direction: "in", wallet: payer.wallet }
            : null,
      });
    }
  });
}

for (const parallel of [true, false]) {
  test.each(["laptop", "second"])(
    `a withdrawal on %s during a send with parallel set to ${parallel}`,
    async (device) => {
      const { world, app, order } = await setup({ parallel });
      const tab = await world.open("payer", device);
      const before = await world.sendings();
      await world.next({ answer: "pending", lands: 5n });
      expect(
        (await app.pay(await quoted(app, order("send")), crypto.randomUUID()))
          .state,
      ).toBe("pending");
      await world.arrive("payer", { units: cost + 1n });
      const withdraw = await quoted(tab, order("withdraw"));
      expect(await tab.pay(withdraw, crypto.randomUUID())).toMatchObject(
        parallel ? { state: "moved" } : { state: "untouched", reason: "busy" },
      );
      const sent = before + (parallel ? 2 : 1);
      expect(await world.sendings()).toBe(sent);
      await world.wait(5n);
      expect((await tab.pay(withdraw, crypto.randomUUID())).state).toBe(
        "moved",
      );
      expect(await world.sendings()).toBe(sent + 1);
      expect(balance(await account(app))).toBe(parallel ? 1n : cost + 1n);
    },
  );
}

for (const registeringNeedsSol of [true, false]) {
  test(`registration without SOL with registeringNeedsSol ${registeringNeedsSol}`, async () => {
    const world = pretendUmbra({ registeringNeedsSol });
    await world.join("payer", { units: 0n, sol: false });
    const app = await world.open("payer");
    const result = await app.register();
    expect(result).toMatchObject(
      registeringNeedsSol
        ? { state: "untouched", reason: "needs-sol" }
        : { state: "moved" },
    );
    expect((await account(app)).registered).toBe(!registeringNeedsSol);
  });
}

test.each([
  ["deposit", 100_000000n, 100_000000n, 0n, 99_850000n, 0n],
  ["send", 150_000000n, 100_000000n, 100000n, 99_900000n, 49_850000n],
  ["withdraw", 80_000000n, 50_000000n, 150000n, 49_850000n, 29_850000n],
] satisfies [
  Exclude<Action, "merge">,
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
][])(
  "the printed %s example settles exactly",
  async (action, start, amount, protocol, arrives, left) => {
    const deposit = action === "deposit";
    const { world, app, order, receiver, payer, recipient } = await setup(
      {},
      deposit ? [] : [start],
      deposit ? start : 0n,
    );
    const offer = await quoted(app, order(action, amount));
    expect(offer).toMatchObject({
      leaves: usdcUnits(start - left),
      protocolFee: usdcUnits(protocol),
      relayerFee: usdcUnits(150000n),
      arrives: usdcUnits(arrives),
    });
    expect((await app.pay(offer, crypto.randomUUID())).state).toBe("moved");
    expect(
      deposit
        ? await world.walletUnits(payer.wallet)
        : balance(await account(app)),
    ).toBe(left);
    expect(
      action === "withdraw"
        ? await world.walletUnits(recipient.wallet)
        : balance(await account(receiver)),
    ).toBe(arrives);
  },
);

test("a send meeting the order minimum falls one unit short on arrival", async () => {
  const { app, order } = await setup();
  const { send } = required(await app.rules());
  const amount = usdcUnits(1001n);
  expect(
    payment({ action: "send", amount, balance: usdcUnits(cost), terms: send }),
  ).toMatchObject({
    ok: true,
    arrives: usdcUnits(999n),
  });
  expect(await app.quote(order("send", amount.raw))).toBe("below-minimum");
});

test("a quoted deposit leaves one unit too little to withdraw alone", async () => {
  const { app, order } = await setup();
  const rules = required(await app.rules());
  const amount = usdcUnits(301003n);
  const deposit = order("deposit", amount.raw);
  const offer = await quoted(app, deposit);
  expect(offer.arrives.raw).toBe(151003n);
  expect(canWithdrawAlone(offer.arrives, rules.withdraw)).toBe(false);
  expect(
    payment({
      action: "deposit",
      amount,
      balance: amount,
      terms: rules.deposit,
      withdrawal: rules.withdraw,
    }),
  ).toEqual({ ok: false, reason: "stuck" });
  expect(quoteMatches(offer, deposit, rules)).toBe(false);
});

type Priced = Exclude<Action, "merge">;

function expectedQuote(
  action: Priced,
  amount: Usdc,
  funds: Usdc,
  prices: Pick<Rules, Priced>,
) {
  const result = payment({
    amount,
    balance: funds,
    ...(action === "deposit"
      ? { action, terms: prices.deposit, withdrawal: prices.withdraw }
      : { action, terms: prices[action] }),
  });
  if (!result.ok) {
    if (result.reason !== "stuck" || action !== "deposit") return result.reason;
    const fee = prices.deposit.relayerFee.raw;
    const arrives = amount.raw - fee;
    if (canWithdrawAlone(usdcUnits(arrives), prices.withdraw))
      throw new Error("Withdrawable deposit refused");
    return arrives < prices.deposit.minimum.raw
      ? "below-minimum"
      : [false, amount.raw, 0n, fee, arrives];
  }
  if (result.arrives.raw < prices[action].minimum.raw) return "below-minimum";
  return [
    true,
    result.leaves.raw,
    result.protocolFee.raw,
    result.relayerFee.raw,
    result.arrives.raw,
  ];
}

test(
  "10000 random orders and terms agree to the unit except for the two minimum rules",
  { timeout: 60000 },
  async () => {
    const value = fc.bigInt({ min: 0n, max: 5_000000n }).map(usdcUnits);
    const fees = { relayerFee: value, minimum: value };
    const terms = fc.record({
      ...fees,
      rate: fc.bigInt({ min: 0n, max: 9999n }),
    });
    const counts = { deposit: 0, send: 0, withdraw: 0 };
    const funds = 100_000000n;
    const { world, app, order } = await setup({}, [funds], funds);
    await fc.assert(
      fc.property(
        fc.constantFrom("deposit", "send", "withdraw"),
        fc.bigInt({ min: 0n, max: 110_000000n }).map(usdcUnits),
        fc.record({ deposit: fc.record(fees), send: terms, withdraw: terms }),
        async (action, amount, prices) => {
          await world.set({ terms: prices });
          const requested = order(action, amount.raw);
          const offer = await app.quote(requested);
          const actual =
            typeof offer === "string"
              ? offer
              : [
                  quoteMatches(offer, requested, required(await app.rules())),
                  offer.leaves.raw,
                  offer.protocolFee.raw,
                  offer.relayerFee.raw,
                  offer.arrives.raw,
                ];
          expect(actual).toEqual(
            expectedQuote(action, amount, usdcUnits(funds), prices),
          );
          if (typeof actual !== "string" && actual[0] === true)
            counts[action]++;
        },
      ),
      runs,
    );
    for (const count of Object.values(counts))
      expect(count).toBeGreaterThanOrEqual(1000);
  },
);

function fates(window: bigint, weight = 1): fc.Arbitrary<Fate> {
  return fc.oneof(
    {
      weight,
      arbitrary: fc.record({
        answer: fc.constantFrom("moved", "pending", "failed", "none"),
        lands: fc.bigInt({ min: 1n, max: window }),
      }),
    },
    fc.record({
      answer: fc.constantFrom("pending", "failed", "none"),
      lands: fc.constant(null),
    }),
  );
}

test("only a real note adds to the total", async () => {
  const { world } = await setup();
  const before = await world.total();
  await world.arrive("payer", { token: "fake" });
  expect(await world.total()).toBe(before);
  await world.arrive("payer");
  expect(await world.total()).toBe(before + 5_000000n);
});

test("a real note counts toward the total before opening and after closing", async () => {
  const { world, app } = await setup();
  const before = await world.total();
  const start = (await account(app)).through;
  await world.arrive("payer", {
    units: cost,
    opens: start + 1n,
    closes: start + 2n,
  });
  for (let elapsed = 0; elapsed <= 2; elapsed++) {
    if (elapsed > 0) await world.wait(1n);
    expect(await world.total()).toBe(before + cost);
  }
});

test.each(["new", "payer"])(
  "joining adds to a wallet that received a withdrawal for %s",
  async (name) => {
    const { world, app } = await setup();
    const before = await world.total();
    const to = `wallet_${name}`;
    const initial = await world.walletUnits(to);
    const offer = await quoted(app, {
      action: "withdraw",
      amount: usdcUnits(1_000000n),
      to,
    });
    expect((await app.pay(offer, crypto.randomUUID())).state).toBe("moved");
    const credited = initial + offer.arrives.raw;
    expect(await world.walletUnits(to)).toBe(credited);
    const { wallet } = await world.join(name, { units: cost });
    expect(await world.walletUnits(wallet)).toBe(credited + cost);
    expect(await world.total()).toBe(before + cost);
  },
);

type Trial = { payer: string; quote: Quote; result: Result };
type Participant = {
  name: string;
  wallet: string;
  address: string;
  first: Umbra;
  second: Umbra;
};

test(
  "10000 worlds conserve the joined funds and spend each note at most once",
  { timeout: 60000 },
  async () => {
    const person = fc.integer({ min: 0, max: 2 });
    const event = fc.record({
      from: person,
      to: person,
      device: fc.constantFrom("first", "second"),
      action: fc.constantFrom("deposit", ...actions),
      amount: fc.bigInt({ min: 1n, max: 6_000000n }),
      fate: fates(windows.deposit, 4),
      wait: fc.oneof(
        fc.bigInt({ min: 0n, max: 400n }),
        fc.constant(windows.withdraw + 1n),
      ),
      behind: fc.oneof(fc.constant(0n), fc.bigInt({ min: 1n, max: 300n })),
      pause: fc.option(fc.constantFrom(...actions)),
      restart: fc.boolean(),
    });
    const counts = {
      deposit: 0,
      send: 0,
      withdraw: 0,
      merge: 0,
      moved: 0,
      untouched: 0,
    };
    await fc.assert(
      fc.property(
        picks,
        fc.array(event, { minLength: 1, maxLength: 12, size: "max" }),
        async (selection, steps) => {
          const world = pretendUmbra({ messages: "all", picks: selection });
          const people: Participant[] = [];
          let joined = 0n;
          for (const units of [9_000000n, 13_000000n, 17_000000n]) {
            const name = String(people.length);
            const { wallet, address } = await world.join(name, { units });
            joined += units;
            const first = await world.open(name, "first");
            const second = await world.open(name, "second");
            if ((await first.register()).state !== "moved")
              throw new Error("Registration failed");
            people.push({ name, wallet, address, first, second });
          }
          const registrations = await world.sendings();
          const trials = new Map<PaymentId, Trial>();
          for (const { fate } of steps) await world.next(fate);

          async function reconcile(final: boolean) {
            const spent = new Set<string>();
            const landed = new Map<PaymentId, string>();
            let funds = 0n;
            let fees = 0n;
            for (const { first, wallet, address } of people) {
              const view = await account(first);
              funds += (await world.walletUnits(wallet)) + balance(view);
              const seen = new Set<PaymentId>();
              for (const entry of view.history) {
                for (const note of entry.spent) {
                  if (spent.has(note.id)) throw new Error("Note spent twice");
                  spent.add(note.id);
                }
                const id = required(readMessage(required(entry.message)).id);
                const { result, quote } = required(trials.get(id));
                if (result.state === "untouched")
                  throw new Error("Refused payment landed");
                if (seen.has(id)) throw new Error("Duplicate history entry");
                seen.add(id);
                const previous = landed.get(id);
                if (previous !== undefined) {
                  if (previous !== entry.transaction)
                    throw new Error("Payment landed twice");
                } else {
                  landed.set(id, entry.transaction);
                  fees += quote.protocolFee.raw + quote.relayerFee.raw;
                  if (final) counts[quote.order.action]++;
                }
              }
              for (const [id, trial] of trials) {
                if (
                  trial.payer === address &&
                  trial.result.state === "moved" &&
                  (!seen.has(id) || landed.get(id) !== trial.result.transaction)
                ) {
                  throw new Error("Missing final payment");
                }
              }
            }
            const total = await world.total();
            expect(total).toBe(joined);
            expect(total - funds).toBe(fees);
            expect(
              (await world.sendings()) - registrations,
            ).toBeGreaterThanOrEqual(landed.size);
          }

          for (const step of steps) {
            const payer = required(people[step.from]);
            const recipient = required(people[step.to]);
            const { action, device } = step;
            const app = payer[device];
            await world.wait(step.wait);
            await world.set({ behind: step.behind, paused: [] });
            const quote = await app.quote(
              action === "merge"
                ? { action }
                : {
                    action,
                    amount: usdcUnits(step.amount),
                    to:
                      action === "withdraw"
                        ? recipient.wallet
                        : recipient.address,
                  },
            );
            if (typeof quote !== "string") {
              if (
                action === "merge" &&
                !quoteMatches(quote, { action }, required(await app.rules()))
              ) {
                throw new Error("Wrong merge fee");
              }
              if (step.pause !== null)
                await world.set({ paused: [step.pause] });
              const id = crypto.randomUUID();
              const result = await app.pay(quote, id);
              if (result.state === "untouched" || result.state === "moved")
                counts[result.state]++;
              trials.set(id, { payer: payer.address, quote, result });
            }
            if (step.restart) {
              await world.close(app);
              payer[device] = await world.open(payer.name, device);
            }
            if (step.behind > 0n) {
              for (const owner of people) {
                const view = await account(owner[device]);
                if (view.history.some((entry) => entry.slot > view.through))
                  throw new Error("Lag exposed later history");
              }
              await world.set({ behind: 0n });
            }
            await reconcile(false);
          }
          await world.wait(windows.withdraw + 1n);
          await reconcile(true);
        },
      ),
      runs,
    );
    for (const count of Object.values(counts)) expect(count).toBeGreaterThan(0);
  },
);

type Attempt = {
  id: PaymentId;
  quote: Quote;
  slot: bigint;
  landBy: bigint | null;
};

async function submit(
  app: Umbra,
  order: Order,
  id = crypto.randomUUID(),
  text?: string,
) {
  const quote = await quoted(app, order);
  const { slot } = required(await app.rules());
  const attempt = { id, quote, slot, landBy: quote.landBy };
  const result = await app.pay(quote, id, text);
  if (result.state === "untouched") throw new Error(result.reason);
  if (result.state === "pending") attempt.landBy = result.landBy;
  return attempt;
}

function sentWithId(view: Account, { id }: Attempt) {
  return view.history.some(
    (entry) =>
      entry.spent.length > 0 &&
      entry.message !== null &&
      readMessage(entry.message).id === id,
  );
}

function withdrew(view: Account, { id, quote, slot, landBy }: Attempt) {
  const { order } = quote;
  if (order.action !== "withdraw") return false;
  const matches = view.history.filter(
    (entry) =>
      entry.slot >= slot &&
      (landBy === null || entry.slot <= landBy) &&
      entry.public?.direction === "out" &&
      entry.public.wallet === order.to &&
      entry.public.units === quote.arrives.raw &&
      sum(entry.spent) - sum(entry.received) === quote.leaves.raw,
  );
  if (matches.length === 0) return false;
  for (const entry of matches) {
    const holders = view.payments.filter(
      ({ notes }) =>
        notes.length === entry.spent.length &&
        notes.every((key) => entry.spent.some((note) => note.id === key)),
    );
    if (holders.length === 1 && holders[0]?.id === id) return true;
  }
  return null;
}

async function resolve(
  app: Umbra,
  attempt: Attempt,
  matches: (view: Account, attempt: Attempt) => boolean | null,
) {
  const view = await app.account();
  if (view === null) return "unresolved";
  const match = matches(view, attempt);
  if (match === true) return "paid";
  if (
    match === null ||
    attempt.landBy === null ||
    view.through <= attempt.landBy
  )
    return "unresolved";
  return "retry";
}

async function immediately(app: Umbra, { quote, id }: Attempt) {
  const { order } = quote;
  await submit(app, order, order.action === "send" ? id : undefined);
}

async function afterFifteenMinutes(app: Umbra, attempt: Attempt) {
  const elapsed = required(await app.rules()).slot - attempt.slot;
  if (elapsed >= 2250n && !sentWithId(await account(app), attempt))
    await immediately(app, attempt);
}

async function trustingOldHistory(app: Umbra, attempt: Attempt) {
  if (
    required(await app.rules()).slot > required(attempt.landBy) &&
    !sentWithId(await account(app), attempt)
  ) {
    await immediately(app, attempt);
  }
}

async function trustingReleasedNotes(app: Umbra, attempt: Attempt) {
  const view = await account(app);
  const local = required(view.payments.find((p) => p.id === attempt.id));
  if (attempt.landBy === null && !local.held && !sentWithId(view, attempt))
    await immediately(app, attempt);
}

const marker = "receipt";
const markedText = "x".repeat(44 - 16) + marker;

async function lookingPastByte44(app: Umbra, attempt: Attempt) {
  const status = await resolve(app, attempt, (view) =>
    view.history.some(
      (entry) =>
        entry.spent.length > 0 &&
        entry.message !== null &&
        readMessage(entry.message).text.endsWith(marker),
    ),
  );
  if (status === "retry")
    await submit(app, attempt.quote.order, attempt.id, markedText);
}

async function lookingForWithdrawalId(app: Umbra, attempt: Attempt) {
  if ((await resolve(app, attempt, sentWithId)) === "retry")
    await immediately(app, attempt);
}

async function usingSendWindow(app: Umbra, attempt: Attempt) {
  const wrong = { ...attempt, landBy: attempt.slot + windows.send };
  if ((await resolve(app, wrong, withdrew)) === "retry")
    await immediately(app, attempt);
}

async function replacingUsedNote(app: Umbra, attempt: Attempt) {
  const offer = await quoted(app, attempt.quote.order);
  const result = await app.pay(offer, attempt.id);
  if (result.state === "untouched" && result.reason === "note-used")
    await immediately(app, attempt);
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function received(
  { world, recipient, receiver }: Setup,
  action: "send" | "withdraw",
) {
  return action === "send"
    ? balance(await account(receiver))
    : world.walletUnits(recipient.wallet);
}

const mistakes = [
  ["retrying a send immediately", "send", immediately, 0n],
  [
    "counting fifteen minutes as 2250 slots of 400 ms",
    "send",
    afterFifteenMinutes,
    2250n,
  ],
  [
    "reading stale history after the last landing slot",
    "send",
    trustingOldHistory,
    "past",
  ],
  [
    "trusting released notes and stale history without a last landing slot",
    "send",
    trustingReleasedNotes,
    windows.send,
  ],
  ["looking for a marker after byte 44", "send", lookingPastByte44, "past"],
  [
    "looking for an ID on a withdrawal",
    "withdraw",
    lookingForWithdrawalId,
    "past",
  ],
  [
    "using the send window for a withdrawal",
    "withdraw",
    usingSendWindow,
    windows.send + 1n,
  ],
  ["replacing a used note on a second computer", "send", replacingUsedNote, 0n],
] satisfies [
  string,
  "send" | "withdraw",
  (app: Umbra, attempt: Attempt) => Promise<void>,
  bigint | "past",
][];

test.each(mistakes)(
  "%s pays the receiver twice",
  async (_, action, retry, delay) => {
    const released = retry === trustingReleasedNotes;
    const second = retry === replacingUsedNote;
    const ctx = await setup({
      landBy: released ? "never" : "before",
      picks: second ? "largest" : "fresh",
    });
    const { app, world, order } = ctx;
    await world.next({ answer: "none", lands: second ? 1n : windows[action] });
    const attempt = await submit(
      app,
      order(action),
      undefined,
      retry === lookingPastByte44 ? markedText : undefined,
    );
    const wait =
      delay === "past" ? required(attempt.landBy) - attempt.slot + 1n : delay;
    const stale = released || retry === trustingOldHistory;
    await world.wait(wait);
    if (stale) await world.set({ behind: wait - windows.send + 1n });
    if (second) await world.during("proving", () => world.wait(1n));
    await retry(second ? await world.open("payer", "second") : app, attempt);
    await world.wait(windows[action]);
    await world.set({ behind: 0n });
    const view = await account(app);
    expect(view.history.filter((entry) => entry.spent.length > 0)).toHaveLength(
      2,
    );
    expect(new Set(view.payments.map((p) => p.id)).size).toBe(
      action === "withdraw" ? 2 : 1,
    );
    expect(await received(ctx, action)).toBe(2n * attempt.quote.arrives.raw);
  },
);

test.each(["kind", "wallet", "amount", "arrival"])(
  "the withdrawal app ignores a final entry with different %s",
  async (difference) => {
    const { world, app, payer, order } = await setup({ landBy: "before" });
    await world.next({ answer: "none", lands: null });
    const pending = await submit(app, order("withdraw"));
    const other = await world.open("payer", "second");
    const different =
      difference === "kind"
        ? order("send")
        : difference === "wallet"
          ? { ...order("withdraw"), to: payer.wallet }
          : order("withdraw", difference === "amount" ? 900000n : 1_000000n);
    if (difference === "arrival")
      await world.set({ terms: { withdraw: { rate: 40n } } });
    await submit(other, different);
    expect(await resolve(app, pending, withdrew)).toBe("unresolved");
    await world.wait(windows.withdraw + spendQuoteLifetime);
    expect(await resolve(app, pending, withdrew)).toBe("retry");
  },
);

test.each([
  ["leaves a withdrawal on unrecorded notes unresolved", true, false],
  ["cannot explain a resend by a local send that never lands", true, true],
  ["ignores a withdrawal on unrecorded notes and pays twice", false, false],
] satisfies [string, boolean, boolean][])(
  "the withdrawal app %s",
  async (_, careful, local) => {
    const ctx = await setup({ landBy: "before", picks: "largest" }, [
      cost,
      cost,
      cost,
    ]);
    const { world, app, order } = ctx;
    const second = await world.open("payer", "second");
    await world.next({ answer: "none", lands: 6n, again: "other-notes" });
    const attempt = await submit(app, order("withdraw"));
    if (local) {
      await world.next({ answer: "none", lands: null });
      await submit(app, order("send"));
    }
    await submit(second, order("send"));
    await world.wait(1n);
    const view = await account(app);
    const original = required(view.payments[0]).notes;
    expect(view.history[1]?.spent.map((note) => note.id)).toEqual(original);
    const resend = required(view.history[0]);
    expect(resend.public).toMatchObject({
      direction: "out",
      wallet: ctx.recipient.wallet,
      units: attempt.quote.arrives.raw,
    });
    expect(resend.spent.map((note) => note.id)).not.toEqual(original);
    expect(view.payments[1]?.notes).toEqual(
      local ? resend.spent.map((note) => note.id) : undefined,
    );
    expect(await received(ctx, "withdraw")).toBe(attempt.quote.arrives.raw);
    await world.wait(required(attempt.landBy) - view.through + 1n);
    const identify = careful
      ? withdrew
      : (history: Account, pending: Attempt) =>
          withdrew(history, pending) === true;
    const status = await resolve(app, attempt, identify);
    if (status === "retry") await immediately(app, attempt);
    expect(status).toBe(careful ? "unresolved" : "retry");
    expect((await account(app)).payments).toHaveLength(
      careful && !local ? 1 : 2,
    );
    expect(await received(ctx, "withdraw")).toBe(
      (careful ? 1n : 2n) * attempt.quote.arrives.raw,
    );
  },
);

test.each([true, false])(
  "a payment closed before sending never lands, frees its notes, and stays listed: %s",
  async (keepsStopped) => {
    const { app, world, order } = await setup({ keepsStopped });
    const proof = Promise.withResolvers<void>();
    await world.during("proving", () => proof.promise);
    const id = crypto.randomUUID();
    void app.pay(await quoted(app, order("send")), id);
    const { payments, history } = await account(app);
    expect(payments).toMatchObject([{ id, held: true }]);
    await world.close(app);
    proof.resolve();
    const again = await world.open("payer");
    const stopped = payments.map((one) => ({ ...one, held: false }));
    expect((await account(again)).payments).toEqual(
      keepsStopped ? stopped : [],
    );
    await world.wait(windows.send * 2n);
    expect((await account(again)).history).toEqual(history);
    const next = await again.pay(
      await quoted(again, order("send", 2_000000n)),
      crypto.randomUUID(),
    );
    expect(next.state).toBe("moved");
  },
);

test("a person can have a real wallet address, and money reaches it", async () => {
  const { app, world } = await setup();
  const wallet = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  expect(await world.join("real", { units: 0n, wallet })).toEqual({
    wallet,
    address: "nimbus_devnet_real",
  });
  const amount = usdcUnits(1_000000n);
  const to = (address: string): Order => ({
    action: "withdraw",
    amount,
    to: address,
  });
  const quote = await quoted(app, to(wallet));
  expect((await app.pay(quote, crypto.randomUUID())).state).toBe("moved");
  expect(await world.walletUnits(wallet)).toBe(quote.arrives.raw);
  expect((await account(app)).history[0]?.public).toMatchObject({
    direction: "out",
    wallet,
  });
  for (const wrong of [
    wallet.slice(0, 31),
    wallet + "z",
    wallet.replace("9", "0"),
    wallet.replace("9", "l"),
    ` ${wallet}`,
  ])
    expect(await app.quote(to(wrong))).toBe("bad-address");
});

test.each(["refused", "dropped on restart"])(
  "the withdrawal app recognises a landing when an earlier payment is %s",
  async (outcome) => {
    const { app, world, order } = await setup();
    const tab = await world.open("payer");
    const proof = Promise.withResolvers<void>();
    await world.during("proving", () => proof.promise);
    const send = await quoted(tab, order("send"));
    const earlier = tab.pay(send, crypto.randomUUID());
    await world.next({ answer: "none", lands: 1n });
    const attempt = await submit(app, order("withdraw"));
    expect((await account(app)).payments).toHaveLength(2);
    let current = app;
    if (outcome === "refused") {
      await world.set({ paused: ["send"] });
      proof.resolve();
      await earlier;
    } else {
      await world.close(tab);
      await world.close(app);
      current = await world.open("payer");
    }
    await world.wait(1n);
    expect((await account(current)).payments).toMatchObject([
      { id: attempt.id, held: false },
    ]);
    expect(await resolve(current, attempt, withdrew)).toBe("paid");
  },
);

test("equal withdrawals on different notes credit only the matching attempt", async () => {
  const { app, world, order } = await setup({ landBy: "before" });
  await world.next({ answer: "none", lands: null });
  const first = await submit(app, order("withdraw"));
  const second = await submit(app, order("withdraw"));
  await world.wait(windows.withdraw + spendQuoteLifetime);
  expect(await resolve(app, first, withdrew)).toBe("unresolved");
  expect(await resolve(app, second, withdrew)).toBe("paid");
});

test.each(["before", "never"] satisfies Settings["landBy"][])(
  "equal withdrawals sharing a freed note stay unresolved with landBy %s",
  async (landBy) => {
    const ctx = await setup({ landBy, picks: "largest" });
    const { app, world, order } = ctx;
    const withdrawal = order("withdraw");
    await world.next({ answer: "none", lands: null });
    const first = await submit(app, withdrawal);
    await world.wait(windows.withdraw + 1n);
    const second = await submit(app, withdrawal);
    const view = await account(app);
    expect(view.payments[0]?.notes).toEqual(view.payments[1]?.notes);
    expect(await received(ctx, "withdraw")).toBe(first.quote.arrives.raw);
    for (const attempt of [first, second])
      expect(await resolve(app, attempt, withdrew)).toBe("unresolved");
  },
);

test("an equal withdrawal sharing one of two notes stays unresolved", async () => {
  const ctx = await setup({ landBy: "before", picks: "largest" }, [
    600000n,
    550000n,
  ]);
  const { app, world, order } = ctx;
  await world.next({ answer: "none", lands: null });
  const attempt = await submit(app, order("withdraw"));
  await world.arrive("payer", { units: 575000n });
  await submit(await world.open("payer", "second"), order("withdraw"));
  expect(await received(ctx, "withdraw")).toBe(attempt.quote.arrives.raw);
  expect(await resolve(app, attempt, withdrew)).toBe("unresolved");
});

test.each(["earlier", "later"])(
  "an equal withdrawal on another computer %s than the landing window permits retry",
  async (when) => {
    const { app, world, order } = await setup({ landBy: "before" });
    const second = await world.open("payer", "second");
    const withdraw = () => submit(second, order("withdraw"));
    if (when === "earlier") {
      await withdraw();
      await world.wait(1n);
    }
    await world.next({ answer: "none", lands: null });
    const attempt = await submit(app, order("withdraw"));
    await world.wait(windows.withdraw + spendQuoteLifetime + 1n);
    if (when === "later") await withdraw();
    expect(await resolve(app, attempt, withdrew)).toBe("retry");
  },
);

for (const landBy of deadlines) {
  test.each(selections)(
    `equal withdrawals on separate notes are both paid after lost answers with landBy ${landBy} and picks %s`,
    async (selection) => {
      const { app, world, order } = await setup({ landBy, picks: selection });
      await world.next({ answer: "none", lands: 1n });
      await world.next({ answer: "none", lands: 2n });
      const first = await submit(app, order("withdraw"));
      const second = await submit(app, order("withdraw"));
      await world.wait(2n);
      for (const attempt of [first, second])
        expect(await resolve(app, attempt, withdrew)).toBe("paid");
    },
  );
}

test("an equal withdrawal landing first on another computer leaves ours identifiable", async () => {
  const { app, world, order } = await setup();
  await world.next({ answer: "none", lands: 6n });
  const attempt = await submit(app, order("withdraw"));
  await submit(await world.open("payer", "second"), order("withdraw"));
  expect(await resolve(app, attempt, withdrew)).toBe("unresolved");
  await world.wait(1n);
  expect(await resolve(app, attempt, withdrew)).toBe("paid");
});

test("equal arrivals on a shared note credit only the withdrawal whose debit matches", async () => {
  const { app, world, order } = await setup({ landBy: "before" }, [cost + 1n]);
  const second = await world.open("payer", "second");
  await world.next({ answer: "none", lands: 1n });
  const first = await submit(app, order("withdraw"));
  const other = await submit(second, order("withdraw", 1_000001n));
  expect(first.quote.arrives.raw).toBe(997000n);
  expect(other.quote.arrives).toEqual(first.quote.arrives);
  await world.wait(windows.withdraw + 1n);
  expect(await resolve(app, first, withdrew)).toBe("paid");
  expect(await resolve(second, other, withdrew)).toBe("retry");
});

test("an exact note match is paid even when a resend also lands", async () => {
  const { app, world, order } = await setup({ landBy: "before" });
  await world.next({ answer: "moved", lands: 1n, again: "other-notes" });
  const attempt = await submit(app, order("withdraw"));
  expect(await resolve(app, attempt, withdrew)).toBe("paid");
});

test(
  "10000 pairs of equal withdrawals never overstate receipts or retry a possible landing",
  { timeout: 60000 },
  async () => {
    const window = windows.withdraw;
    const delay = fc.bigInt({ min: 0n, max: 2n * window });
    const trial = fc.record({ fate: fates(window), resend: fc.boolean() });
    await fc.assert(
      fc.property(
        fc.constantFrom(...deadlines),
        picks,
        fc.tuple(trial, trial),
        fc.oneof(delay, fc.constantFrom(0n, window + 1n)),
        delay,
        fc.bigInt({ min: 1n, max: 2n * window }),
        async (landBy, selection, trials, gap, wait, behind) => {
          const ctx = await setup(
            { landBy, picks: selection },
            Array<bigint>(6).fill(cost),
          );
          const { world, app, order } = ctx;
          const attempts = [];
          for (const { fate, resend } of trials) {
            if (attempts.length > 0) await world.wait(gap);
            await world.next(resend ? { ...fate, again: "other-notes" } : fate);
            const attempt = await submit(app, order("withdraw"));
            attempts.push({ attempt, fate });
          }
          await world.wait(wait);
          const paid = new Set<Attempt>();
          for (const lag of [behind, 0n]) {
            await world.set({ behind: lag });
            const { through, payments, history } = await account(app);
            const retries = [];
            for (const { attempt, fate } of attempts) {
              const status = await resolve(app, attempt, withdrew);
              const note = required(
                payments.find((p) => p.id === attempt.id)?.notes[0],
              );
              if (
                status !== "paid" &&
                payments.every(
                  (p) => p.id === attempt.id || !p.notes.includes(note),
                ) &&
                history.some((entry) => entry.spent[0]?.id === note)
              )
                throw new Error("Missed a withdrawal on uniquely held notes");
              if (status === "paid") paid.add(attempt);
              if (status === "retry") {
                if (
                  fate.lands !== null ||
                  attempt.landBy === null ||
                  through <= attempt.landBy
                )
                  throw new Error("Retry without proven absence");
                retries.push(attempt);
              }
            }
            const amount = required(attempts[0]).attempt.quote.arrives.raw;
            expect(BigInt(paid.size) * amount).toBeLessThanOrEqual(
              await received(ctx, "withdraw"),
            );
            if (lag === 0n) {
              for (const attempt of retries) await immediately(app, attempt);
              break;
            }
            await world.wait(window + spendQuoteLifetime + 1n);
          }
        },
      ),
      runs,
    );
  },
);

for (const action of ["send", "withdraw"] satisfies ("send" | "withdraw")[]) {
  const identify = action === "send" ? sentWithId : withdrew;

  test(`the careful ${action} app retries only when history passes the last landing slot`, async () => {
    const { world, app, order } = await setup({ landBy: "with-answer" });
    await world.next({ answer: "pending", lands: null });
    const pending = await submit(app, order(action));
    await world.wait(windows[action] + 1n);
    await world.set({ behind: 1n });
    const view = await account(app);
    expect(view.through).toBe(pending.landBy);
    expect(view.payments[0]?.held).toBe(false);
    expect(await resolve(app, pending, identify)).toBe("unresolved");
    await world.wait(1n);
    await world.set({ unreachable: true });
    expect(await resolve(app, pending, identify)).toBe("unresolved");
    await world.set({ unreachable: false });
    expect((await account(app)).through).toBe(required(pending.landBy) + 1n);
    expect(await resolve(app, pending, identify)).toBe("retry");
  });

  test(
    `10000 careful ${action} runs recognise unambiguous landings and retry only after proven absence`,
    { timeout: 60000 },
    async () => {
      const window = windows[action];
      const attempt = fc.record({
        fate: fates(window),
        wait: fc.bigInt({ min: 0n, max: 2n * window }),
        behind: fc.bigInt({ min: 0n, max: window }),
        restart: fc.boolean(),
      });
      const counts = {
        paid: 0,
        retry: 0,
        unresolved: 0,
        landedAfterRetry: 0,
      };

      await fc.assert(
        fc.property(
          fc.constantFrom("before", ...deadlines),
          picks,
          fc.array(attempt, { minLength: 1, maxLength: 6, size: "max" }),
          async (landBy, selection, tries) => {
            const notes =
              action === "send"
                ? [cost, cost]
                : [600000n, 600000n, 600000n, 600000n];
            const ctx = await setup({ landBy, picks: selection }, notes);
            const { world, order } = ctx;
            let app = ctx.app;
            const id = action === "send" ? crypto.randomUUID() : undefined;
            if (id !== undefined) {
              const copy = packMessage(id);
              if (typeof copy === "string") throw new Error(copy);
              await world.arrive("payer", { units: 1n }, copy);
            }
            await world.wait(window);
            const before = await world.sendings();
            let status: Awaited<ReturnType<typeof resolve>> = "retry";
            let arrives = 0n;
            for (const step of tries) {
              await world.next(step.fate);
              const pending = await submit(app, order(action), id);
              arrives = pending.quote.arrives.raw;
              if (step.restart) {
                await world.close(app);
                app = await world.open("payer");
              }
              await world.wait(step.wait);
              await world.set({ behind: step.behind });
              status = await resolve(app, pending, identify);
              const elapsed = step.wait - step.behind;
              const last =
                step.fate.answer === "none"
                  ? window + spendQuoteLifetime
                  : window;
              if (
                status === "retry" &&
                (elapsed <= last || pending.landBy === null)
              ) {
                throw new Error("Retry without complete history");
              }
              await world.set({ behind: 0n });
              if (status === "unresolved") {
                await world.wait(window + spendQuoteLifetime + 1n);
                status = await resolve(app, pending, identify);
              }
              if (status !== "retry") break;
            }
            await world.wait(window + 1n);
            const stop = tries.findIndex(
              ({ fate }) =>
                fate.lands !== null ||
                landBy === "never" ||
                (landBy === "with-answer" && fate.answer === "none"),
            );
            const landed =
              stop >= 0 && required(tries[stop]).fate.lands !== null;
            const reused =
              action === "withdraw" && stop >= (selection === "fresh" ? 2 : 1);
            const expected =
              stop < 0 ? "retry" : landed && !reused ? "paid" : "unresolved";
            const attempts = stop < 0 ? tries.length : stop + 1;
            const final = await account(app);
            expect((await world.sendings()) - before).toBe(attempts);
            expect(final.payments).toHaveLength(attempts);
            const ids = final.payments.map((record) => record.id);
            expect(
              action === "withdraw"
                ? new Set(ids).size === attempts
                : ids.every((key) => key === id),
            ).toBe(true);
            expect(
              final.history.filter((entry) => entry.spent.length > 0),
            ).toHaveLength(landed ? 1 : 0);
            expect(await received(ctx, action)).toBe(landed ? arrives : 0n);
            expect(status).toBe(expected);
            counts[status]++;
            if (landBy === "before" && stop > 0 && landed)
              counts.landedAfterRetry++;
          },
        ),
        runs,
      );
      expect(counts.paid + counts.unresolved + counts.retry).toBe(runs.numRuns);
      expect(counts.unresolved).toBeGreaterThan(0);
      expect(counts.landedAfterRetry).toBeGreaterThanOrEqual(1000);
    },
  );
}

test("a resend below the careful send app spends other notes and pays twice in one try", async () => {
  const ctx = await setup({ landBy: "before" });
  const { world, app, order } = ctx;
  const before = await world.sendings();
  await world.next({
    answer: "none",
    lands: windows.send,
    again: "other-notes",
  });
  const pending = await submit(app, order("send"));
  expect(await resolve(app, pending, sentWithId)).toBe("unresolved");
  await world.wait(windows.send);
  expect(await resolve(app, pending, sentWithId)).toBe("paid");
  expect((await account(app)).payments).toHaveLength(1);
  expect((await world.sendings()) - before).toBe(2);
  expect(await received(ctx, "send")).toBe(2n * pending.quote.arrives.raw);
});
