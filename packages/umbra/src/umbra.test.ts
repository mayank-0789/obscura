import { usdcUnits } from "@obscura/money";
import * as fc from "fast-check";
import { describe, expect, expectTypeOf, test } from "vitest";
import {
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
} from "./umbra.ts";

test("only state is readable until the result is narrowed", () => {
  expectTypeOf<keyof Result>().toEqualTypeOf<"state">();
  type Untouched = Extract<Result, { state: "untouched" }>;
  expectTypeOf<Untouched["reason"]>().toEqualTypeOf<Refusal>();
  expectTypeOf<Refusal>().not.toExtend<Quote>();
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

test("readMessage recovers 10000 random version 4 IDs and texts of up to 112 bytes", async () => {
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
});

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
  [28, "hello Bob, thanks for dinner"],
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

test.each([{}, { opens: 42n }, { closes: 43n }])(
  "noteValue counts the usable note at slot 42 with %o",
  (change) => {
    expect(noteValue({ ...note, ...change }, mine, 42n)).toEqual(
      usdcUnits(5_000000n),
    );
  },
);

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

function quote(
  order: Order,
  leaves: bigint,
  protocolFee: bigint,
  arrives: bigint,
): Quote {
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

describe.each([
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
  merge,
])("quoteMatches for $order.action", (example) => {
  test("accepts the exact quote", () => {
    expect(quoteMatches(example, rules)).toBe(true);
  });

  test.each(amounts)("refuses %s one unit too low or too high", (field) => {
    const amount = example[field];
    for (const delta of [-1n, 1n]) {
      const changed = { ...amount, raw: amount.raw + delta };
      expect(quoteMatches({ ...example, [field]: changed }, rules)).toBe(false);
    }
  });
});

test("quoteMatches refuses a deposit leaving only 999 units after withdrawal", () => {
  const stuck = quote(
    { action: "deposit", amount: usdcUnits(301003n), to: "self" },
    301003n,
    0n,
    151003n,
  );
  expect(quoteMatches(stuck, rules)).toBe(false);
});

test.each([
  ["protocolFee", 1n],
  ["relayerFee", 150001n],
])("quoteMatches refuses a balanced merge with %s of %s", (fee, value) => {
  const altered = {
    ...merge,
    [fee]: usdcUnits(value),
    arrives: usdcUnits(22_849999n),
  };
  expect(quoteMatches(altered, rules)).toBe(false);
});
