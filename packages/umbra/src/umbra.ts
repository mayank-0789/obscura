import { payment, type Terms, type Usdc, usdcUnits } from "@obscura/money";

export type Action = "deposit" | "send" | "withdraw" | "merge";

export type WalletAddress = string & { readonly kind?: "wallet" };
export type UmbraAddress = string & { readonly kind?: "umbra" };

export type Order = Readonly<
  | { action: "deposit" | "send"; amount: Usdc; to: UmbraAddress }
  | { action: "withdraw"; amount: Usdc; to: WalletAddress }
  | { action: "merge" }
>;

export type PaymentId = ReturnType<Crypto["randomUUID"]>;

export type Refusal =
  | "declined"
  | "not-registered"
  | "already-registered"
  | "needs-sol"
  | "bad-address"
  | "wrong-network"
  | "recipient-not-registered"
  | "recipient-changed"
  | "not-enough"
  | "busy"
  | "too-many-notes"
  | "nothing-to-merge"
  | "note-used"
  | "nothing-arrives"
  | "below-minimum"
  | "bad-id"
  | "message-too-long"
  | "no-messages"
  | "quote-expired"
  | "terms-changed"
  | "screening"
  | "paused"
  | "unavailable";

export type Quote = Readonly<{
  order: Order;
  leaves: Usdc;
  protocolFee: Usdc;
  relayerFee: Usdc;
  arrives: Usdc;
  /** Last slot for sending. */
  expires: bigint;
  /** Last possible landing slot, or null when unknown. */
  landBy: bigint | null;
}>;

export type Result = Readonly<
  /** This try sent nothing. This says nothing about earlier tries. */
  | { state: "untouched"; reason: Refusal }
  /** Includes a relayer reporting "failed". landBy is a slot, never a block height. */
  | { state: "pending"; landBy: bigint | null }
  | { state: "moved"; transaction: string }
  | { state: "unknown" }
>;

export type Note = Readonly<{
  id: string;
  owner: string;
  network: string;
  token: string;
  zone: number;
  units: bigint;
  /** Usable from this slot, inclusive. */
  opens: bigint;
  /** First unusable slot, or null for no limit. */
  closes: bigint | null;
}>;

export type Entry = Readonly<{
  transaction: string;
  slot: bigint;
  spent: readonly Note[];
  received: readonly Note[];
  public: Readonly<{
    direction: "in" | "out";
    wallet: WalletAddress;
    token: string;
    units: bigint;
  }> | null;
  message: Uint8Array | null;
  payer: string | null;
}>;

export type Account = Readonly<{
  registered: boolean;
  /** Last slot covered by registration, notes and history. */
  through: bigint;
  notes: readonly Note[];
  /** Local payments, oldest first. Held payments reserve their notes. */
  payments: readonly Readonly<{
    id: PaymentId;
    notes: readonly string[];
    /** `held: false` means it landed before this read, or Umbra let it go. On its own it proves neither. */
    held: boolean;
  }>[];
  /** Final entries only, newest first. */
  history: readonly Entry[];
}>;

export type Rules = Readonly<{
  /** The current slot. Never older than anything an `account()` answered before it knew, `held` included. */
  slot: bigint;
  paused: readonly Action[];
  deposit: Omit<Terms, "rate">;
  send: Terms;
  withdraw: Terms;
  merge: Readonly<{ relayerFee: Usdc }>;
}>;

/** Methods never reject. A null response means no answer. */
export interface Umbra {
  readonly address: UmbraAddress;
  rules(): Promise<Rules | null>;
  register(): Promise<Result>;
  quote(order: Order): Promise<Quote | Refusal>;
  pay(quote: Quote, id: PaymentId, text?: string): Promise<Result>;
  account(): Promise<Account | null>;
}

const paymentId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isPaymentId(value: unknown): value is PaymentId {
  return typeof value === "string" && paymentId.test(value);
}

export function packMessage(
  id: string,
  text = "",
): Uint8Array | "bad-id" | "message-too-long" {
  if (!isPaymentId(id)) return "bad-id";
  // Umbra carries at most 128 message bytes.
  const bytes = new Uint8Array(128);
  const { read, written } = new TextEncoder().encodeInto(
    text,
    bytes.subarray(16),
  );
  if (read !== text.length) return "message-too-long";
  const hex = id.replaceAll("-", "");
  for (let i = 0; i < 16; i++) {
    bytes[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  }
  return bytes.subarray(0, 16 + written);
}

export function readMessage(
  bytes: Uint8Array,
): Readonly<{ id: PaymentId | null; text: string }> {
  const hex = (start: number, end: number) =>
    Array.from(bytes.subarray(start, end), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  const candidate: PaymentId = `${hex(0, 4)}-${hex(4, 6)}-${hex(6, 8)}-${hex(8, 10)}-${hex(10, 16)}`;
  const id = isPaymentId(candidate) ? candidate : null;
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const text = decoder.decode(id === null ? bytes : bytes.subarray(16), {
    stream: true,
  });
  return { id, text };
}

export function noteValue(
  note: Note,
  mine: Readonly<{ owner: string; network: string; token: string }>,
  slot: bigint,
): Usdc | null {
  if (
    note.owner !== mine.owner ||
    note.network !== mine.network ||
    note.token !== mine.token ||
    note.zone !== 0 ||
    note.opens > slot ||
    (note.closes !== null && note.closes <= slot) ||
    BigInt.asUintN(64, note.units) !== note.units
  )
    return null;
  return usdcUnits(note.units);
}

export function quoteMatches(
  quote: Quote,
  order: Order,
  rules: Rules,
): boolean {
  if (quote.expires < rules.slot) return false;
  if (quote.landBy !== null && quote.landBy < quote.expires) return false;
  const { order: offered, leaves, protocolFee, relayerFee, arrives } = quote;
  const { action } = offered;
  if (
    [leaves, protocolFee, relayerFee, arrives].some(
      ({ raw }) => BigInt.asUintN(64, raw) !== raw,
    )
  )
    return false;
  if (action === "merge") {
    return (
      order.action === "merge" &&
      arrives.raw > 0n &&
      protocolFee.raw === 0n &&
      relayerFee.raw === rules.merge.relayerFee.raw &&
      leaves.raw === arrives.raw + relayerFee.raw
    );
  }
  if (
    order.action !== action ||
    offered.amount.raw !== order.amount.raw ||
    offered.to !== order.to
  )
    return false;
  const expected = payment({
    amount: offered.amount,
    balance: leaves,
    ...(action === "deposit"
      ? { action, terms: rules.deposit, withdrawal: rules.withdraw }
      : { action, terms: rules[action] }),
  });
  return (
    expected.ok &&
    leaves.raw === expected.leaves.raw &&
    protocolFee.raw === expected.protocolFee.raw &&
    relayerFee.raw === expected.relayerFee.raw &&
    arrives.raw === expected.arrives.raw
  );
}
