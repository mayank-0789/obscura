import {
  addDecimalFixedPoint as add,
  type DecimalFixedPoint,
  decimalFixedPoint,
  divideDecimalFixedPoint as divide,
  formatDecimalFixedPoint,
  gtDecimalFixedPoint as gt,
  ltDecimalFixedPoint as lt,
  multiplyDecimalFixedPoint as multiply,
  rawDecimalFixedPoint,
  subtractDecimalFixedPoint as subtract,
} from "@solana/fixed-points";

type Units = DecimalFixedPoint<"unsigned", 64, 6>;
/** The symbol half never exists. It makes `<`, `>` and `>=` on two amounts a type error. */
export type Usdc = Units | (Units & symbol);

export type Terms = Readonly<{
  rate: bigint;
  relayerFee: Usdc;
  minimum: Usdc;
}>;

type Request = Readonly<
  { amount: Usdc; balance: Usdc } & (
    | {
        action: "deposit";
        terms: Omit<Terms, "rate"> & { readonly rate?: never };
        withdrawal: Terms;
      }
    | { action: "send" | "withdraw"; terms: Terms }
  )
>;

export type PaymentQuote = Readonly<{
  ok: true;
  amount: Usdc;
  leaves: Usdc;
  fees: Usdc;
  protocolFee: Usdc;
  relayerFee: Usdc;
  arrives: Usdc;
  left: Usdc;
}>;

type Payment =
  | PaymentQuote
  | {
      ok: false;
      reason:
        | "bad-rate"
        | "not-enough"
        | "nothing-arrives"
        | "below-minimum"
        | "stuck";
    };

export const usdcUnits: (units: bigint) => Usdc = rawDecimalFixedPoint(
  "unsigned",
  64,
  6,
);
const readUsdc = decimalFixedPoint("unsigned", 64, 6);
const share = rawDecimalFixedPoint("unsigned", 64, 4);
const zero = usdcUnits(0n);
const largest = usdcUnits(18446744073709551615n);
const basisPoints = 10000n;

export function parseUsdc(text: string): Usdc | null {
  if (text.length > 40 || !/^\d*\.?\d{0,6}$/.test(text)) return null;
  try {
    return readUsdc(text);
  } catch {
    return null;
  }
}

export function formatUsdc(amount: Usdc): string {
  const formatter = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  });
  return formatDecimalFixedPoint(formatter, amount);
}

function validRate(rate: bigint) {
  return rate >= 0n && rate < basisPoints;
}

function fee(amount: Usdc, rate: bigint) {
  return multiply(amount, share(rate), "ceil");
}

function afterFee(amount: Usdc, charge: Usdc) {
  return gt(amount, charge) ? subtract(amount, charge) : undefined;
}

export function payment(request: Request): Payment {
  const { amount, balance } = request;
  const { relayerFee, minimum } = request.terms;
  const depositing = request.action === "deposit";
  const rate = depositing ? request.withdrawal.rate : request.terms.rate;
  if (!validRate(rate)) return { ok: false, reason: "bad-rate" };

  const extra = depositing ? zero : relayerFee;
  if (lt(balance, extra) || lt(subtract(balance, extra), amount))
    return { ok: false, reason: "not-enough" };

  const protocolFee = depositing ? zero : fee(amount, rate);
  const arrives = afterFee(amount, depositing ? relayerFee : protocolFee);
  if (arrives === undefined) return { ok: false, reason: "nothing-arrives" };
  if (lt(amount, minimum)) return { ok: false, reason: "below-minimum" };
  if (depositing && !canWithdrawAlone(arrives, request.withdrawal))
    return { ok: false, reason: "stuck" };

  const leaves = add(amount, extra);
  return {
    ok: true,
    amount,
    leaves,
    fees: add(protocolFee, relayerFee),
    protocolFee,
    relayerFee,
    arrives,
    left: subtract(balance, leaves),
  };
}

export function amountToDeliver(arrives: Usdc, rate: bigint): Usdc | null {
  if (!validRate(rate) || !gt(arrives, zero)) return null;
  if (gt(arrives, subtract(largest, fee(largest, rate)))) return null;
  return divide(arrives, share(basisPoints - rate), "ceil");
}

export function canWithdrawAlone(note: Usdc, terms: Terms): boolean {
  if (!validRate(terms.rate)) return false;
  const amount = afterFee(note, terms.relayerFee);
  if (amount === undefined) return false;
  const arrives = afterFee(amount, fee(amount, terms.rate));
  return arrives !== undefined && !lt(arrives, terms.minimum);
}
