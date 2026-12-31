import { usdcUnits } from "@obscura/money";
import * as fc from "fast-check";
import { describe, expect, expectTypeOf, test } from "vitest";
import {
  type Entry,
  type Note,
  noteValue,
  type Order,
  packMessage,
  type Quote,
  quoteMatches,
  readMessage,
  type Refusal,
  type Result,
  type Rules,
  type Umbra,
  type UmbraAddress,
  type WalletAddress,
} from "./umbra.ts";

test("only state is readable until the result is narrowed", () => {
  expectTypeOf<keyof Result>().toEqualTypeOf<"state">();
  type Untouched = Extract<Result, { state: "untouched" }>;
  expectTypeOf<Untouched["reason"]>().toEqualTypeOf<Refusal>();
  expectTypeOf<Refusal>().not.toExtend<Quote>();
});

test("a wallet address and an Umbra address can't be swapped", () => {
  type Withdraw = Order & { action: "withdraw" };
  type Send = Order & { action: "send" };
  type Deposit = Order & { action: "deposit" };
  expectTypeOf<WalletAddress>().not.toExtend<UmbraAddress>();
  expectTypeOf<UmbraAddress>().not.toExtend<WalletAddress>();
  expectTypeOf<Withdraw["to"]>().toEqualTypeOf<WalletAddress>();
  expectTypeOf<Send["to"]>().toEqualTypeOf<UmbraAddress>();
  expectTypeOf<Deposit["to"]>().toEqualTypeOf<UmbraAddress>();
  expectTypeOf<Umbra["address"]>().toEqualTypeOf<UmbraAddress>();
  type Public = NonNullable<Entry["public"]>;
  expectTypeOf<Public["wallet"]>().toEqualTypeOf<WalletAddress>();
});

const id = "00010203-0405-4607-8809-0a0b0c0d0e0f";
const idBytes = new Uint8Array([
  0, 1, 2, 3, 4, 5, 0x46, 7, 0x88, 9, 10, 11, 12, 13, 14, 15,
]);
const encoder = new TextEncoder();

test("packMessage writes the 16 ID bytes in order before the UTF-8 text", () => {
  expect(packMessage(id)).toEqual(idBytes);
  expect(packMessage(id, "é!")).toEqual(
    new Uint8Array([...idBytes, 0xc3, 0xa9, 0x21]),
  );
});

test.each([
  ["x", 111, 127],
  ["x", 112, 128],
  ["é", 56, 128],
])("packMessage fits %s repeated %i times in %i bytes", (char, count, size) => {
  expect(packMessage(id, char.repeat(count))).toHaveLength(size);
});

test.each([
  ["x", 113],
  ["é", 57],
])("packMessage refuses %s repeated %i times", (char, count) => {
  expect(packMessage(id, char.repeat(count))).toBe("message-too-long");
});

test.each([
  "",
  id.replaceAll("-", ""),
  id.toUpperCase(),
  id.replace("-4607", "-1607"),
  id.replace("-8809", "-c809"),
  id.slice(0, -1),
  "0" + id,
  id + "0",
])("packMessage refuses invalid ID %j", (invalid) => {
  expect(packMessage(invalid)).toBe("bad-id");
});

test(
  "readMessage recovers 10000 random version 4 IDs and texts of up to 112 bytes",
  { timeout: 60000 },
  async () => {
    const texts = fc
      .string({ unit: "binary", maxLength: 112, size: "max" })
      .filter((text) => encoder.encode(text).length <= 112);
    await fc.assert(
      fc.property(fc.uuid({ version: 4 }), texts, (randomId, text) => {
        const bytes = packMessage(randomId, text);
        expect(typeof bytes === "string" ? bytes : readMessage(bytes)).toEqual({
          id: randomId,
          text,
        });
      }),
      { numRuns: 10000 },
    );
  },
);

test.each([
  ["x".repeat(29), "x".repeat(28)],
  ["x".repeat(27) + "é", "x".repeat(27)],
])(
  "readMessage keeps only complete characters in 44 bytes of %s",
  (text, prefix) => {
    const bytes = new Uint8Array([...idBytes, ...encoder.encode(text)]);
    expect(readMessage(bytes.subarray(0, 44))).toEqual({ id, text: prefix });
  },
);

test.each([
  [28, "paid: Coffee and two muffins"],
  [16, "1234567é1234567"],
  [15, "abcdefGé123456"],
  [0, ""],
])("readMessage treats %i bytes without an ID as plain text", (size, text) => {
  const bytes = encoder.encode(text);
  expect(bytes).toHaveLength(size);
  expect(readMessage(bytes)).toEqual({ id: null, text });
});

test("readMessage keeps a leading byte order mark in the text", () => {
  const text = "\ufeffhi";
  const bytes = new Uint8Array([...idBytes, ...encoder.encode(text)]);
  expect(readMessage(bytes)).toEqual({ id, text });
});

test("readMessage recognises a 16-byte ID alone", () => {
  expect(readMessage(idBytes)).toEqual({ id, text: "" });
});

const mine = { owner: "self", network: "devnet", token: "usdc" };
const note: Note = {
  ...mine,
  id: "note",
  zone: 0,
  units: 5_000000n,
  opens: 40n,
  closes: null,
};

test.each([
  {},
  { opens: 42n },
  { closes: 43n },
  { units: 18446744073709551614n },
  { units: 18446744073709551615n },
])("noteValue counts the usable note at slot 42 with %o", (change) => {
  const counted = { ...note, ...change };
  expect(noteValue(counted, mine, 42n)).toEqual(usdcUnits(counted.units));
});

test.each([
  { owner: "other" },
  { network: "testnet" },
  { token: "other" },
  { zone: 1 },
  { opens: 43n },
  { closes: 42n },
  { units: -1n },
  { units: 18446744073709551616n },
])("noteValue refuses the note at slot 42 with %o", (change) => {
  expect(noteValue({ ...note, ...change }, mine, 42n)).toBeNull();
});

const fees = { relayerFee: usdcUnits(150000n), minimum: usdcUnits(1000n) };
const rules: Rules = {
  slot: 42n,
  paused: [],
  deposit: fees,
  send: { ...fees, rate: 10n },
  withdraw: { ...fees, rate: 30n },
  merge: { relayerFee: usdcUnits(150000n) },
};

function quote<T extends Order>(
  order: T,
  leaves: bigint,
  protocolFee: bigint,
  arrives: bigint,
): Quote & { order: T } {
  return {
    order,
    leaves: usdcUnits(leaves),
    protocolFee: usdcUnits(protocolFee),
    relayerFee: usdcUnits(150000n),
    arrives: usdcUnits(arrives),
    expires: 322n,
    landBy: null,
  };
}

const merge = quote({ action: "merge" }, 23_000000n, 0n, 22_850000n);
const amounts = [
  "leaves",
  "protocolFee",
  "relayerFee",
  "arrives",
] satisfies (keyof Quote)[];

const priced = [
  quote(
    { action: "deposit", amount: usdcUnits(100_000000n), to: "self" },
    100_000000n,
    0n,
    99_850000n,
  ),
  quote(
    { action: "send", amount: usdcUnits(100_000000n), to: "recipient" },
    100_150000n,
    100000n,
    99_900000n,
  ),
  quote(
    { action: "withdraw", amount: usdcUnits(50_000000n), to: "wallet" },
    50_150000n,
    150000n,
    49_850000n,
  ),
];

describe.each([...priced, merge])(
  "quoteMatches for $order.action",
  (example) => {
    const { order, expires } = example;

    test.each([
      [rules.slot - 1n, null, false],
      [rules.slot - 1n, rules.slot + 1n, false],
      [rules.slot, null, true],
      [1n, 2n, false],
    ])(
      "checks expiry %s and landBy %s against the current slot",
      (last, landBy, valid) => {
        expect(
          quoteMatches({ ...example, expires: last, landBy }, order, rules),
        ).toBe(valid);
      },
    );

    test.each([expires - 1n, expires, expires + 1n, null])(
      "checks the last landing slot %s against expiry",
      (landBy) => {
        expect(
          quoteMatches({ ...example, landBy }, structuredClone(order), rules),
        ).toBe(landBy === null || landBy >= expires);
      },
    );

    test("refuses a different kind of order", () => {
      const to: string = order.action === "merge" ? "recipient" : order.to;
      const amount = order.action === "merge" ? example.leaves : order.amount;
      const action = order.action === "send" ? "withdraw" : "send";
      const requested: Order = { action, amount, to };
      expect(quoteMatches(example, requested, rules)).toBe(false);
    });

    test.each(amounts)("refuses %s one unit too low or too high", (field) => {
      const amount = example[field];
      for (const delta of [-1n, 1n]) {
        const changed = Object.assign({}, amount, { raw: amount.raw + delta });
        expect(
          quoteMatches({ ...example, [field]: changed }, order, rules),
        ).toBe(false);
      }
    });
  },
);

test.each([...priced, merge])(
  "quoteMatches refuses two wrong fees that add up for $order.action",
  (example) => {
    for (const unit of [-1n, 1n]) {
      const offer = {
        ...example,
        protocolFee: Object.assign({}, example.protocolFee, {
          raw: example.protocolFee.raw + unit,
        }),
        relayerFee: usdcUnits(example.relayerFee.raw - unit),
      };
      expect(quoteMatches(offer, example.order, rules)).toBe(false);
    }
  },
);

const tooLarge = 2n ** 64n;
test.each([...priced, merge])(
  "quoteMatches refuses amounts for $order.action that don't fit, and never throws",
  (example) => {
    for (const field of amounts)
      for (const raw of [tooLarge, tooLarge ** 2n, -tooLarge])
        expect(
          quoteMatches(
            {
              ...example,
              [field]: Object.assign({}, example[field], { raw }),
            },
            example.order,
            rules,
          ),
        ).toBe(false);
  },
);

test.each([-1n, 0n])(
  "quoteMatches knows a balanced merge of the largest amount from one unit more (%s)",
  (off) => {
    const leaves = tooLarge + off;
    const offer = {
      ...merge,
      leaves: Object.assign({}, merge.leaves, { raw: leaves }),
      arrives: Object.assign({}, merge.arrives, {
        raw: leaves - rules.merge.relayerFee.raw,
      }),
    };
    expect(quoteMatches(offer, merge.order, rules)).toBe(off < 0n);
  },
);

test("quoteMatches distinguishes kinds even when all four amounts are identical", () => {
  const terms = { ...fees, rate: 0n };
  const sameFees = { ...rules, send: terms, withdraw: terms };
  const send = {
    action: "send",
    amount: merge.arrives,
    to: "recipient",
  } satisfies Order;
  const offer = { ...merge, order: send };
  expect(quoteMatches(offer, send, sameFees)).toBe(true);
  expect(quoteMatches(offer, { ...send, action: "withdraw" }, sameFees)).toBe(
    false,
  );
  expect(quoteMatches(offer, merge.order, sameFees)).toBe(false);
  expect(quoteMatches(merge, send, sameFees)).toBe(false);
});

describe.each(priced)("quoteMatches for $order.action", (example) => {
  const { order } = example;
  test.each([-1n, 1n])("refuses a requested amount off by %s unit", (delta) => {
    const amount = usdcUnits(order.amount.raw + delta);
    expect(quoteMatches(example, { ...order, amount }, rules)).toBe(false);
  });

  test("refuses a different receiver", () => {
    expect(quoteMatches(example, { ...order, to: order.to + "x" }, rules)).toBe(
      false,
    );
  });
});

test("quoteMatches refuses a deposit leaving only 999 units after withdrawal", () => {
  const stuck = quote(
    { action: "deposit", amount: usdcUnits(301003n), to: "self" },
    301003n,
    0n,
    151003n,
  );
  expect(quoteMatches(stuck, stuck.order, rules)).toBe(false);
});

test.each([-1n, 0n, 1n])(
  "quoteMatches requires a positive arrival for a balanced merge leaving %s units after fees",
  (arrives) => {
    const offer = {
      ...merge,
      leaves: usdcUnits(rules.merge.relayerFee.raw + arrives),
      arrives: Object.assign({}, merge.arrives, { raw: arrives }),
    };
    expect(quoteMatches(offer, merge.order, rules)).toBe(arrives > 0n);
  },
);

test.each([
  ["protocolFee", 1n],
  ["relayerFee", 150001n],
])("quoteMatches refuses a balanced merge with %s of %s", (fee, value) => {
  const altered = {
    ...merge,
    [fee]: usdcUnits(value),
    arrives: usdcUnits(22_849999n),
  };
  expect(quoteMatches(altered, merge.order, rules)).toBe(false);
});
