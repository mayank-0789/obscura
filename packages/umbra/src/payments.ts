import { usdcUnits } from "@obscura/money";
import * as U from "./umbra.ts";

type Box = Readonly<{
  read(name: string): Promise<unknown>;
  write(name: string, value: unknown): Promise<void>;
}>;
type Wallet = U.WalletAddress;
type List = readonly Payment[];
type Room = Readonly<{
  /** undefined: it couldn't be opened. */
  box: Box | undefined;
  signal: AbortSignal;
  address: Wallet;
}>;

export type Payment = Pick<U.Quote, "order" | "leaves" | "arrives"> &
  Readonly<{
    id: U.PaymentId;
    /** Slot read before sending. */
    since: bigint;
    /** Last slot in which it can land, or null while unknown. */
    landBy: bigint | null;
    /** Notes Umbra held for it, or null while unknown. */
    notes: readonly string[] | null;
  }> &
  Readonly<
    { state: "open" | "not-paid" } | { state: "paid"; transaction: string }
  >;

/** What the user has to know before saying yes. */
export type Offer = Readonly<{
  quote: U.Quote;
  /** The same payment, still open. */
  open: List;
  /** Payments out that the list doesn't know, of this kind and at least this amount. */
  unknown: readonly U.Entry[];
  /** Umbra holds a payment the list doesn't know. */
  held: boolean;
  /** The history couldn't be read, or is behind. */
  behind: boolean;
  /** This payment can't be written down. */
  unsaved: boolean;
}>;

export type Blocked =
  "locked" | "paying" | "open" | "held" | "behind" | "unsaved";
type Asked = Offer | Blocked | U.Refusal;
type Answer = U.Result | Blocked | "changed";
type Warnings = Omit<Offer, "quote">;
type Seen = { order: U.Order; paid: number; details: Warnings };
type State = Pick<Offer, "held" | "behind" | "unsaved"> &
  Readonly<{
    /** null: the list can't be read. */
    payments: List | null;
    /** Nothing was saved here when the room opened. */
    isNew: boolean;
    paying: boolean;
  }>;

function check(valid: boolean): asserts valid {
  if (!valid) throw new TypeError("Damaged payment list");
}
function fields(value: unknown): asserts value is Record<string, unknown> {
  check(typeof value === "object" && value !== null);
}
function decimal(value: unknown) {
  check(typeof value === "string" && /^(0|[1-9]\d*)$/.test(value));
  return BigInt(value);
}

const isText = (value: unknown) => typeof value === "string";
function readOrder(value: unknown): U.Order {
  fields(value);
  const { action, amount, to } = value;
  check(Object.keys(value).length === (action === "merge" ? 1 : 3));
  if (action === "merge") return { action };
  check(action === "send" || action === "deposit" || action === "withdraw");
  check(isText(to));
  return { action, amount: usdcUnits(decimal(amount)), to };
}
function readPayment(value: unknown): Payment {
  fields(value);
  const { id, order, notes, state, transaction } = value;
  const { since, landBy, leaves, arrives } = value;
  check(Object.keys(value).length === (state === "paid" ? 9 : 8));
  check(U.isPaymentId(id));
  check(notes === null || (Array.isArray(notes) && notes.every(isText)));
  const item = {
    id,
    order: readOrder(order),
    notes,
    since: decimal(since),
    landBy: landBy === null ? null : decimal(landBy),
    leaves: usdcUnits(decimal(leaves)),
    arrives: usdcUnits(decimal(arrives)),
  };
  if (state === "paid" && isText(transaction))
    return { ...item, state, transaction };
  check(state === "open" || state === "not-paid");
  return { ...item, state };
}

const claimed = (list: List) =>
  new Set(list.flatMap((p) => (p.state === "paid" ? [p.transaction] : [])));
function readList(value: unknown) {
  check(Array.isArray(value));
  const list = Array.from(value, readPayment);
  check(new Set(list.map((p) => p.id)).size === list.length);
  check(claimed(list).size === list.filter((p) => p.state === "paid").length);
  return list;
}
function store({ order, leaves, arrives, since, landBy, ...rest }: Payment) {
  return {
    ...rest,
    order:
      order.action === "merge"
        ? order
        : { ...order, amount: String(order.amount.raw) },
    leaves: String(leaves.raw),
    arrives: String(arrives.raw),
    since: String(since),
    landBy: landBy?.toString() ?? null,
  };
}

const sum = (notes: readonly U.Note[]) =>
  notes.reduce((total, n) => total + n.units, 0n);
const spent = (e: U.Entry) => sum(e.spent) - sum(e.received);
function transfer(e: U.Entry, way: "in" | "out", wallet: Wallet) {
  const move = e.public;
  return move?.direction === way && move.wallet === wallet ? move.units : null;
}

function alike(p: Payment, e: U.Entry, wallet: Wallet) {
  const { order, leaves, arrives, since, landBy } = p;
  if (e.slot <= since || (landBy !== null && e.slot > landBy)) return false;
  const { action } = order;
  if (action === "deposit") return transfer(e, "in", wallet) === leaves.raw;
  if (action === "withdraw") {
    const out = transfer(e, "out", order.to);
    return out === arrives.raw && spent(e) === leaves.raw;
  }
  if (action !== "merge" || e.public !== null) return false;
  return spent(e) === leaves.raw - arrives.raw;
}
function judge(list: List, view: U.Account, slot: bigint, wallet: Wallet) {
  const taken = claimed(list);
  const numbered = new Map<U.PaymentId, U.Entry>();
  const spentIds = new Set<string>();
  const plain: U.Entry[] = [];
  for (const e of view.history) {
    for (const n of e.spent) spentIds.add(n.id);
    const id = e.message === null ? null : U.readMessage(e.message).id;
    if (id === null) plain.push(e);
    else if (e.spent.length > 0 || transfer(e, "in", wallet) !== null)
      numbered.set(id, e);
  }
  return list.map((p): Payment => {
    if (p.state !== "open") return p;
    const local = view.payments.find((one) => one.id === p.id);
    const notes = p.notes ?? local?.notes ?? null;
    const released = local?.held === false;
    const { action } = p.order;
    // 6,000 slots allow for a 15-minute send even if the sent marker was lost.
    const bounded = action === "send" || action === "deposit";
    const landBy = p.landBy ?? (released && bounded ? slot + 6000n : null);
    const known =
      notes === p.notes && landBy === p.landBy ? p : { ...p, notes, landBy };
    const past = landBy !== null && view.through >= landBy;
    const similar = plain.filter(
      (e) => !taken.has(e.transaction) && alike(known, e, wallet),
    );
    const exact = (e: U.Entry) =>
      notes?.length === e.spent.length &&
      e.spent.every((n) => notes.includes(n.id));
    let match = numbered.get(p.id);
    if (action !== "deposit") match ??= similar.find(exact);
    else if (released || past) match ??= similar.at(-1);
    if (match !== undefined && !taken.has(match.transaction)) {
      taken.add(match.transaction);
      return { ...known, state: "paid", transaction: match.transaction };
    }
    if (similar.length > 0) return known;
    const used = notes?.some((id) => spentIds.has(id)) ?? false;
    return used || past ? { ...known, state: "not-paid" } : known;
  });
}

function same(a: U.Order, b: U.Order) {
  if (a.action !== b.action) return false;
  if (a.action === "merge" || b.action === "merge") return true;
  if (a.amount.raw !== b.amount.raw) return false;
  return a.action === "deposit" || a.to === b.to;
}
function outgoing(order: U.Order, e: U.Entry, wallet: Wallet) {
  if (order.action === "merge") return false;
  const amount = order.amount.raw;
  if (order.action === "deposit") {
    const incoming = transfer(e, "in", wallet);
    return incoming !== null && incoming >= amount;
  }
  if (spent(e) < amount) return false;
  if (order.action === "withdraw") return transfer(e, "out", order.to) !== null;
  return e.public === null;
}
function changed(now: Warnings, seen: Warnings) {
  return (
    (now.held && !seen.held) ||
    (now.behind && !seen.behind) ||
    now.open.some((p) => !seen.open.some((o) => o.id === p.id)) ||
    now.unknown.some(
      (e) => !seen.unknown.some((o) => o.transaction === e.transaction),
    )
  );
}

export function openPayments(umbra: U.Umbra, { box, signal, address }: Room) {
  const flags = { held: false, behind: true, unsaved: false };
  let state: State = { ...flags, payments: [], isNew: false, paying: false };
  let floor: bigint | undefined;
  let releasedAt: bigint | undefined;
  let history: readonly U.Entry[] = [];
  let queue: Promise<unknown> | undefined;
  const listeners = new Set<() => void>();
  const offers = new WeakMap<Offer, Seen>();
  const unanswered: U.Result = { state: "unknown" };
  const exit = (o: U.Order) =>
    o.action === "merge" || (o.action === "withdraw" && o.to === address);

  function show(change: Partial<State>) {
    if (signal.aborted) return;
    state = { ...state, ...change };
    for (const listen of listeners) listen();
  }
  async function load() {
    if (signal.aborted) return;
    try {
      check(box !== undefined);
      const value = await box.read("payments");
      const isNew = value === undefined;
      show({ payments: isNew ? [] : readList(value), isNew });
    } catch {
      show({ payments: null, unsaved: true });
    }
  }

  async function wait<T>(work: Promise<T>, stopped: T, ms?: number) {
    if (signal.aborted) return stopped;
    const end = Promise.withResolvers<T>();
    const stop = () => end.resolve(stopped);
    signal.addEventListener("abort", stop);
    const timer = ms === undefined ? undefined : setTimeout(stop, ms);
    try {
      return await Promise.race([end.promise, work]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
  }
  function run<T>(work: () => Promise<T>, failed: T) {
    queue ??= Promise.resolve().then(load);
    const done = queue
      .then(() => (signal.aborted ? failed : work()))
      .catch(() => failed);
    queue = done;
    return wait<T | "locked">(done, "locked");
  }

  async function save(next: List) {
    if (signal.aborted || state.payments === null || box === undefined)
      return false;
    try {
      await box.write("payments", next.map(store));
    } catch {
      show({ unsaved: true });
      return false;
    }
    show({ payments: next, unsaved: false });
    return true;
  }

  async function settle() {
    const view = await umbra.account();
    signal.throwIfAborted();
    const rules = await umbra.rules();
    const list = state.payments ?? [];
    let held = state.held;
    let next = list;
    let behind = true;
    if (view !== null && rules !== null) {
      const ids = new Set(list.map((p) => p.id));
      const holding = view.payments.some((p) => p.held && !ids.has(p.id));
      releasedAt = held && !holding ? (releasedAt ?? rules.slot) : undefined;
      held = holding || (releasedAt !== undefined && view.through < releasedAt);
      floor ??= rules.slot;
      behind = view.through < floor;
      if (!behind) {
        floor = view.through;
        history = view.history;
        next = judge(list, view, rules.slot, address);
      }
    }
    if (state.unsaved || next.some((p, i) => p !== list[i])) await save(next);
    show({ behind, held });
  }

  async function review(order: U.Order) {
    await settle();
    const { held, behind, unsaved, payments } = state;
    const list = payments ?? [];
    const related = list.filter((p) => same(p.order, order));
    const open = related.filter((p) => p.state === "open");
    if (!exit(order)) {
      if (unsaved) return "unsaved";
      if (behind) return "behind";
      if (held) return "held";
      if (open.length > 0) return "open";
    }
    const taken = claimed(list);
    const unknown = history.filter(
      (e) => !taken.has(e.transaction) && outgoing(order, e, address),
    );
    const paid = related.filter((p) => p.state === "paid").length;
    return { paid, details: { held, behind, unsaved, open, unknown } };
  }
  async function ask(order: U.Order): Promise<Asked> {
    const asked = structuredClone(order);
    const now = await review(asked);
    if (typeof now === "string") return now;
    signal.throwIfAborted();
    const quote = await umbra.quote(order);
    if (typeof quote === "string") return quote;
    const offer = { quote, ...now.details };
    offers.set(offer, { order: asked, ...now });
    return offer;
  }

  async function apply(id: U.PaymentId, result: U.Result) {
    const list = state.payments ?? [];
    if (result.state === "untouched") floor = undefined;
    if (result.state === "moved" && claimed(list).has(result.transaction))
      return unanswered;
    const i = list.findIndex((p) => p.id === id);
    const p = list[i];
    if (p?.state !== "open") return result;
    if (result.state === "untouched") await save(list.toSpliced(i, 1));
    else if (result.state === "moved") {
      const { transaction } = result;
      await save(list.with(i, { ...p, state: "paid", transaction }));
    } else if (result.state === "pending" && result.landBy !== null) {
      const { landBy } = result;
      if (p.landBy === null || landBy > p.landBy)
        await save(list.with(i, { ...p, landBy }));
    }
    return result;
  }
  async function pay(offer: Offer, text?: string): Promise<Answer> {
    const quote = structuredClone(offer.quote);
    const now = await review(quote.order);
    if (typeof now === "string") return now;
    const seen = offers.get(offer);
    if (seen?.paid !== now.paid) return "changed";
    if (changed(now.details, seen.details)) return "changed";
    signal.throwIfAborted();
    const rules = await umbra.rules();
    if (rules === null) return { state: "untouched", reason: "unavailable" };
    if (!U.quoteMatches(quote, seen.order, rules)) {
      const reason =
        rules.slot > quote.expires ? "quote-expired" : "terms-changed";
      return { state: "untouched", reason };
    }
    const id = crypto.randomUUID();
    const { order, leaves, arrives, landBy } = quote;
    const terms = { order, leaves, arrives, landBy, since: rules.slot };
    const entry: Payment = { ...terms, id, state: "open", notes: null };
    const saved = await save([...(state.payments ?? []), entry]);
    if (!saved && !seen.details.unsaved)
      return exit(order) ? "changed" : "unsaved";
    signal.throwIfAborted();
    offers.delete(offer);
    const pending = umbra.pay(quote, id, text);
    const result = await wait<U.Result | null>(pending, null, 120_000);
    if (result !== null) return apply(id, result);
    void pending.then((late) => run(() => apply(id, late), unanswered));
    return unanswered;
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      if (!signal.aborted) listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Reads the history and closes what it proves. Never pays. */
    async settle() {
      if (!state.paying) await run(settle, undefined);
    },
    /** Settles, then asks Umbra for a quote. */
    async ask(order: U.Order): Promise<Asked> {
      if (signal.aborted) return "locked";
      if (state.paying) return "paying";
      return run(() => ask(order), "unavailable");
    },
    /** Pays an offer once. "changed": something about it is new, so ask again. */
    async pay(offer: Offer, text?: string): Promise<Answer> {
      if (signal.aborted) return "locked";
      if (state.paying) return "paying";
      show({ paying: true });
      const done = run(() => pay(offer, text), unanswered);
      return done.finally(() => show({ paying: false }));
    },
    /** Forgets a payment that is "not-paid". */
    async dismiss(id: U.PaymentId) {
      await run(async () => {
        const list = state.payments ?? [];
        const i = list.findIndex((p) => p.id === id && p.state === "not-paid");
        if (i >= 0) await save(list.toSpliced(i, 1));
      }, undefined);
    },
  };
}
