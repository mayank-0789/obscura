import type { DecimalFixedPoint } from "@solana/fixed-points";
import * as fc from "fast-check";
import { expect, expectTypeOf, test } from "vitest";
import {
  amountToDeliver,
  canWithdrawAlone,
  formatUsdc,
  parseUsdc,
  payment,
  type PaymentQuote,
  type Terms,
  type Usdc,
  usdcUnits,
} from "./money.ts";

const maxUnits = 18446744073709551615n;
const units = fc.bigInt({ min: 0n, max: maxUnits });

test("USDC requires unsigned 64-bit units with six decimals", () => {
  expect(usdcUnits(1n)).toMatchObject({
    signedness: "unsigned",
    totalBits: 64,
    decimals: 6,
  });
  expectTypeOf<number>().not.toExtend<Usdc>();
  expectTypeOf<bigint>().not.toExtend<Usdc>();
  expectTypeOf<DecimalFixedPoint<"unsigned", 64, 9>>().not.toExtend<Usdc>();
});

test.each([-1n, 18446744073709551616n])(
  "refuses out-of-range units %s",
  (raw) => {
    expect(() => usdcUnits(raw)).toThrow("out of range");
  },
);

test.each([
  ["0", 0n],
  ["0.000001", 1n],
  ["100", 100000000n],
  ["0.1", 100000n],
  [".5", 500000n],
  ["5.", 5000000n],
  ["007", 7000000n],
  ["18446744073709.551615", 18446744073709551615n],
  ["0018446744073709.551615", 18446744073709551615n],
  ["1".padStart(40, "0"), 1_000000n],
])("reads %s as %s units", (text, raw) => {
  expect(parseUsdc(text)).toEqual(usdcUnits(raw));
});

test.each([
  "",
  "1".padStart(41, "0"),
  ".",
  "abc",
  "1,000",
  "1e3",
  "0x10",
  " ",
  " 1",
  "1 ",
  "1 2",
  "1\t",
  "1\n",
  "1\u20092",
  "+1",
  "-1",
  "-0",
  "1.0000000",
  "0.0000001",
  "١",
  "１",
  "1.2.3",
  "NaN",
  "Infinity",
  "9".repeat(60),
  "18446744073709.551616",
])("refuses typed text %j", (text) => {
  expect(parseUsdc(text)).toBeNull();
});

test.each([
  [0n, "0.00"],
  [1n, "0.000001"],
  [100000n, "0.10"],
  [1234500000n, "1,234.50"],
  [18446744073709551615n, "18,446,744,073,709.551615"],
])("shows %s units as %s", (raw, shown) => {
  expect(formatUsdc(usdcUnits(raw))).toBe(shown);
});

test("displayed amounts read back exactly across the unsigned 64-bit range", async () => {
  await fc.assert(
    fc.property(units, (raw) => {
      const shown = formatUsdc(usdcUnits(raw));
      expect(parseUsdc(shown.replaceAll(",", ""))).toEqual(usdcUnits(raw));
    }),
    { numRuns: 10000 },
  );
});

type Request = Parameters<typeof payment>[0];

function charges(relayerFee = 0n, minimum = 0n) {
  return { relayerFee: usdcUnits(relayerFee), minimum: usdcUnits(minimum) };
}

function terms(rate: bigint, relayerFee = 0n, minimum = 0n): Terms {
  return { rate, ...charges(relayerFee, minimum) };
}

function deposit(amount: bigint, withdrawal: Terms, relayerFee = 0n) {
  return payment({
    action: "deposit",
    amount: usdcUnits(amount),
    balance: usdcUnits(amount),
    terms: charges(relayerFee),
    withdrawal,
  });
}

function spend(
  action: "send" | "withdraw",
  amount: bigint,
  balance: bigint,
  policy: Terms,
) {
  return payment({
    action,
    amount: usdcUnits(amount),
    balance: usdcUnits(balance),
    terms: policy,
  });
}

function outcome(result: ReturnType<typeof payment>) {
  return result.ok ? "ok" : result.reason;
}

function success(
  amount: bigint,
  leaves: bigint,
  protocolFee: bigint,
  relayerFee: bigint,
  arrives: bigint,
  left: bigint,
): PaymentQuote {
  return {
    ok: true,
    amount: usdcUnits(amount),
    leaves: usdcUnits(leaves),
    fees: usdcUnits(protocolFee + relayerFee),
    protocolFee: usdcUnits(protocolFee),
    relayerFee: usdcUnits(relayerFee),
    arrives: usdcUnits(arrives),
    left: usdcUnits(left),
  };
}

test("deposit terms exclude rates and only ok is readable before narrowing", () => {
  type DepositTerms = Extract<Request, { action: "deposit" }>["terms"];
  const variable = terms(0n);
  expectTypeOf({ ...charges(), rate: 0n }).not.toExtend<DepositTerms>();
  expectTypeOf(variable).not.toExtend<DepositTerms>();
  expectTypeOf<keyof ReturnType<typeof payment>>().toEqualTypeOf<"ok">();
});

test("depositing 100 from 100 delivers 99.85 after the relayer fee", () => {
  expect(deposit(100_000000n, terms(30n, 150000n), 150000n)).toEqual(
    success(100_000000n, 100_000000n, 0n, 150000n, 99_850000n, 0n),
  );
});

test("sending 100 from 150 includes the protocol fee and adds the relayer fee", () => {
  expect(spend("send", 100_000000n, 150_000000n, terms(10n, 150000n))).toEqual(
    success(100_000000n, 100_150000n, 100000n, 150000n, 99_900000n, 49_850000n),
  );
});

test("withdrawing 100 from 150 delivers 99.70", () => {
  expect(
    spend("withdraw", 100_000000n, 150_000000n, terms(30n, 150000n)),
  ).toEqual(
    success(100_000000n, 100_150000n, 300000n, 150000n, 99_700000n, 49_850000n),
  );
});

test("withdrawing 50 from 80 leaves 29.85", () => {
  expect(
    spend("withdraw", 50_000000n, 80_000000n, terms(30n, 150000n)),
  ).toEqual(
    success(50_000000n, 50_150000n, 150000n, 150000n, 49_850000n, 29_850000n),
  );
});

function roundedFee(amount: bigint, rate: bigint) {
  return (amount * rate + 9999n) / 10000n;
}

function reference(request: Request) {
  const amount = request.amount.raw;
  const balance = request.balance.raw;
  const relayer = request.terms.relayerFee.raw;
  const depositing = request.action === "deposit";
  const rate = depositing ? request.withdrawal.rate : request.terms.rate;
  const leaves = depositing ? amount : amount + relayer;
  const fee = depositing ? 0n : roundedFee(amount, rate);
  const arrives = leaves - relayer - fee;
  if (rate < 0n || rate > 9999n) return { ok: false, reason: "bad-rate" };
  if (leaves > balance) return { ok: false, reason: "not-enough" };
  if (arrives <= 0n) return { ok: false, reason: "nothing-arrives" };
  if (amount < request.terms.minimum.raw)
    return { ok: false, reason: "below-minimum" };
  if (depositing) {
    const available = arrives - request.withdrawal.relayerFee.raw;
    const net = (available * (10000n - rate)) / 10000n;
    if (net <= 0n || net < request.withdrawal.minimum.raw)
      return { ok: false, reason: "stuck" };
  }
  return success(amount, leaves, fee, relayer, arrives, balance - leaves);
}

const small = fc.bigInt({ min: 0n, max: 1000n });
const validRate = fc.bigInt({ min: 0n, max: 9999n });

test("every action returns all amounts or the first refusal across the unsigned 64-bit range", async () => {
  const value = fc.oneof(units, small).map(usdcUnits);
  const rate = fc.oneof(
    fc.bigInt({ min: -1n, max: 10000n }),
    fc.constantFrom(-1n, 0n, 9999n, 10000n),
  );
  const fees = { relayerFee: value, minimum: value };
  const withRate = fc.record({ rate, ...fees });
  const common = { amount: value, balance: value };
  const requests = fc.oneof(
    fc.record({
      ...common,
      action: fc.constant("deposit"),
      terms: fc.record(fees),
      withdrawal: withRate,
    }),
    fc.record({
      ...common,
      action: fc.constantFrom("send", "withdraw"),
      terms: withRate,
    }),
  );
  const seen = new Set<string>();
  await fc.assert(
    fc.property(fc.limitShrink(requests, 256), (request) => {
      const result = payment(request);
      expect(result).toStrictEqual(reference(request));
      seen.add(result.ok ? request.action : result.reason);
      if (!result.ok) return;
      expect(result.leaves.raw).toBe(result.arrives.raw + result.fees.raw);
    }),
    { numRuns: 10000 },
  );
  expect(seen).toEqual(
    new Set([
      "deposit",
      "send",
      "withdraw",
      "bad-rate",
      "not-enough",
      "nothing-arrives",
      "below-minimum",
      "stuck",
    ]),
  );
});

test.each([10n, 30n])(
  "rounds fees up and accounts for every unit at rate %s",
  (rate) => {
    const mismatches: bigint[] = [];
    const action = rate === 10n ? "send" : "withdraw";
    const policy = terms(rate, 2n);
    for (let amount = 0n; amount <= 100000n; amount++) {
      const result = spend(action, amount, 100002n, policy);
      const fee = roundedFee(amount, rate);
      if (amount === fee) {
        if (outcome(result) !== "nothing-arrives") mismatches.push(amount);
      } else if (
        !result.ok ||
        result.protocolFee.raw !== fee ||
        result.relayerFee.raw !== 2n ||
        result.leaves.raw !== amount + 2n ||
        result.leaves.raw !== result.arrives.raw + fee + 2n
      )
        mismatches.push(amount);
    }
    expect(mismatches).toEqual([]);
  },
);

test("delivering 100 at rate 10 needs 100.100101", () => {
  expect(amountToDeliver(usdcUnits(100_000000n), 10n)).toEqual(
    usdcUnits(100_100101n),
  );
});

test.each([
  [0n, 10n],
  [1n, -1n],
  [1n, 10000n],
])("cannot deliver %s units at rate %s", (target, rate) => {
  expect(amountToDeliver(usdcUnits(target), rate)).toBeNull();
});

test.each([0n, 10n, 30n, 9999n])(
  "delivers the largest possible target at rate %s",
  (rate) => {
    const target = maxUnits - roundedFee(maxUnits, rate);
    const amount = amountToDeliver(usdcUnits(target), rate);
    expect(amount).not.toBeNull();
    if (amount === null) return;
    const result = spend("send", amount.raw, maxUnits, terms(rate));
    expect(result.ok && result.arrives.raw).toBe(target);
  },
);

test.each([10n, 30n, 9999n])(
  "refuses one unit above the largest possible target at rate %s",
  (rate) => {
    const target = maxUnits - roundedFee(maxUnits, rate);
    expect(amountToDeliver(usdcUnits(target + 1n), rate)).toBeNull();
  },
);

test("the smallest send delivers the target exactly and fits a payment", async () => {
  const targets = validRate.chain((rate) =>
    fc.record({
      rate: fc.constant(rate),
      target: fc.bigInt({
        min: 1n,
        max: maxUnits - roundedFee(maxUnits, rate),
      }),
    }),
  );
  await fc.assert(
    fc.property(targets, ({ target, rate }) => {
      const amount = amountToDeliver(usdcUnits(target), rate);
      expect(amount).not.toBeNull();
      if (amount === null) return;
      const less = amount.raw - 1n;
      expect(amount.raw - roundedFee(amount.raw, rate)).toBe(target);
      expect(less - roundedFee(less, rate)).toBeLessThan(target);
      const result = spend("send", amount.raw, maxUnits, terms(rate));
      expect(result.ok && result.arrives.raw).toBe(target);
    }),
    { numRuns: 10000 },
  );
});

test.each([
  [-1n, "bad-rate"],
  [0n, "ok"],
  [9999n, "ok"],
  [10000n, "bad-rate"],
])(
  "checks rate %s on spends and on the withdrawal after a deposit",
  (rate, expected) => {
    const policy = terms(rate);
    expect(outcome(spend("send", 10000n, 10000n, policy))).toBe(expected);
    expect(outcome(deposit(10000n, policy))).toBe(expected);
    expect(canWithdrawAlone(usdcUnits(10000n), policy)).toBe(expected === "ok");
  },
);

test.each([
  [101n, "not-enough"],
  [102n, "ok"],
  [103n, "ok"],
])(
  "sending 100 plus 2 needs a balance of 102, given %s",
  (balance, expected) => {
    expect(outcome(spend("send", 100n, balance, terms(10n, 2n)))).toBe(
      expected,
    );
  },
);

test("a full balance cannot cover one more unit than the largest relayer fee", () => {
  expect(outcome(spend("send", 1n, maxUnits, terms(10n, maxUnits)))).toBe(
    "not-enough",
  );
});

test.each([10n, 30n, 9999n])(
  "accounts for the largest payment and note at rate %s",
  (rate) => {
    const policy = terms(rate);
    const fee = roundedFee(maxUnits, rate);
    const expected = success(maxUnits, maxUnits, fee, 0n, maxUnits - fee, 0n);
    expect(deposit(maxUnits, policy)).toEqual(
      success(maxUnits, maxUnits, 0n, 0n, maxUnits, 0n),
    );
    expect(spend("send", maxUnits, maxUnits, policy)).toEqual(expected);
    expect(spend("withdraw", maxUnits, maxUnits, policy)).toEqual(expected);
    expect(canWithdrawAlone(usdcUnits(maxUnits), policy)).toBe(true);
  },
);

test.each([
  [1n, "nothing-arrives"],
  [2n, "nothing-arrives"],
  [3n, "ok"],
])(
  "deducts the relayer fee of 2 from a deposit of %s units",
  (amount, expected) => {
    expect(outcome(deposit(amount, terms(0n), 2n))).toBe(expected);
  },
);

test.each([
  [99n, "below-minimum"],
  [100n, "ok"],
  [101n, "ok"],
])(
  "checks the minimum of 100 against the requested %s units",
  (amount, expected) => {
    expect(outcome(spend("withdraw", amount, 103n, terms(30n, 2n, 100n)))).toBe(
      expected,
    );
  },
);

test("overlapping deposit refusals return only the first reason", () => {
  const amount = usdcUnits(1n);
  const request = {
    action: "deposit",
    amount,
    balance: usdcUnits(0n),
    terms: charges(maxUnits, maxUnits),
    withdrawal: terms(10000n),
  } satisfies Request;
  expect(outcome(payment(request))).toBe("bad-rate");
  const valid = { ...request, withdrawal: terms(0n, maxUnits) };
  expect(outcome(payment(valid))).toBe("not-enough");
  const funded = { ...valid, balance: amount };
  expect(outcome(payment(funded))).toBe("nothing-arrives");
  expect(outcome(payment({ ...funded, terms: charges(0n, 2n) }))).toBe(
    "below-minimum",
  );
});

test.each([
  [102n, false, "stuck"],
  [103n, true, "ok"],
  [104n, true, "ok"],
])(
  "a note of %s units protects deposits without blocking withdrawal",
  (note, usable, expected) => {
    const policy = terms(30n, 2n, 100n);
    expect(canWithdrawAlone(usdcUnits(note), policy)).toBe(usable);
    expect(outcome(deposit(note, policy))).toBe(expected);
    expect(outcome(spend("withdraw", 100n, note, policy))).toBe("ok");
  },
);

test("withdrawals allow either meaning of the minimum and deposits satisfy both", async () => {
  await fc.assert(
    fc.property(
      fc.record({
        amount: small,
        note: small,
        fee: small,
        minimum: small,
        depositFee: small,
        rate: validRate,
      }),
      ({ amount, note, fee, minimum, depositFee, rate }) => {
        const policy = terms(rate, fee, minimum);
        const arrives = amount - roundedFee(amount, rate);
        const withdrawable =
          amount + fee <= note &&
          arrives > 0n &&
          (amount >= minimum || arrives >= minimum);
        expect(spend("withdraw", amount, note, policy).ok).toBe(withdrawable);

        const available = note - fee;
        const net =
          available > 0n ? available - roundedFee(available, rate) : 0n;
        const safe = available >= minimum && net > 0n && net >= minimum;
        expect(canWithdrawAlone(usdcUnits(note), policy)).toBe(safe);
        expect(deposit(note + depositFee, policy, depositFee).ok).toBe(safe);
      },
    ),
    { numRuns: 10000 },
  );
});
