import { usdcUnits } from "@obscura/money";
import * as U from "./umbra.ts";

type Box = Readonly<{
  read(name: string): Promise<unknown>;
  /** Stops, or never starts, once `limit` aborts. */
  write(name: string, value: unknown, limit?: AbortSignal): Promise<void>;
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
    /** Last slot the history covered before sending. */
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
  /** The same payment, already paid. The newest is last. */
  paid: List;
  /** Payments out that the list doesn't know, of this kind and at least this amount. */
  unknown: readonly U.Entry[];
  /** Umbra holds a payment the list doesn't know. */
  held: boolean;
  /** The history couldn't be read, or is behind. */
  behind: boolean;
  /** This payment can't be written down. */
  unsaved: boolean;
}>;

type Warning = "unsaved" | "behind" | "held";
const warnings: Warning[] = ["unsaved", "behind", "held"];
export type Blocked = "locked" | "paying" | "open" | Warning;
type Asked = Offer | Blocked | U.Refusal;
type Answer = U.Result | Blocked | "changed";
type State = Pick<Offer, Warning> &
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
function storeOrder(order: U.Order) {
  const { action } = order;
  if (action === "merge") return { action };
  return { action, amount: String(order.amount.raw), to: order.to };
}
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
  check(item.landBy === null || item.landBy >= item.since);
  if (state === "paid" && isText(transaction))
    return { ...item, state, transaction };
  check(state === "open" || state === "not-paid");
  return { ...item, state };
}

const paymentIds = (list: List) => new Set(list.map((p) => p.id));
const claimed = (list: List) =>
  new Set(list.flatMap((p) => (p.state === "paid" ? [p.transaction] : [])));
function readList(value: unknown) {
  check(Array.isArray(value));
  const list = Array.from(value, readPayment);
  check(paymentIds(list).size === list.length);
  check(claimed(list).size === list.filter((p) => p.state === "paid").length);
  return list;
}
function store({ order, leaves, arrives, since, landBy, ...rest }: Payment) {
  return {
    ...rest,
    order: storeOrder(order),
    leaves: String(leaves.raw),
    arrives: String(arrives.raw),
    since: String(since),
    landBy: landBy?.toString() ?? null,
  };
}

type Movement = Readonly<{
  entry: U.Entry;
  net: bigint;
  deposit: bigint | null;
}>;
function transfer(e: U.Entry, way: "in" | "out", wallet: Wallet) {
  const move = e.public;
  return move?.direction === way && move.wallet === wallet ? move.units : null;
}
function readHistory(view: U.Account, wallet: Wallet, token: string) {
  const sum = (notes: readonly U.Note[]) =>
    notes.reduce((acc, n) => (n.token === token ? acc + n.units : acc), 0n);
  const movements: Movement[] = [];
  const plain: Movement[] = [];
  const numbered = new Map<U.PaymentId, Movement>();
  const spentIds = new Set<string>();
  for (const entry of view.history) {
    for (const n of entry.spent) spentIds.add(n.id);
    if (entry.public !== null && entry.public.token !== token) continue;
    const deposit = transfer(entry, "in", wallet);
    const net = sum(entry.spent) - sum(entry.received);
    const movement = { entry, net, deposit };
    movements.push(movement);
    const id = entry.message === null ? null : U.readMessage(entry.message).id;
    if (id === null) plain.push(movement);
    else if (entry.spent.length > 0 || deposit !== null)
      numbered.set(id, movement);
  }
  return { movements, plain, numbered, spentIds };
}

function fits(p: Payment, { entry, net, deposit }: Movement) {
  const { order, leaves, arrives } = p;
  const { action } = order;
  if (action === "deposit") return deposit === leaves.raw;
  if (action === "withdraw")
    return (
      transfer(entry, "out", order.to) === arrives.raw && net === leaves.raw
    );
  if (entry.public !== null) return false;
  return net === (action === "merge" ? leaves.raw - arrives.raw : leaves.raw);
}
function inTime({ since, landBy }: Payment, { slot }: U.Entry) {
  return slot > since && (landBy === null || slot <= landBy);
}
function alike(p: Payment, m: Movement) {
  return p.order.action !== "send" && inTime(p, m.entry) && fits(p, m);
}
function exact(notes: Payment["notes"], entry: U.Entry) {
  if (notes?.length !== entry.spent.length) return false;
  const ids = new Set(notes);
  return entry.spent.every((n) => ids.delete(n.id));
}
function judge(
  list: List,
  view: U.Account,
  unknown: U.Account["payments"],
  slot: bigint,
  { plain, numbered, spentIds }: ReturnType<typeof readHistory>,
) {
  const taken = claimed(list);
  const local = new Map(view.payments.map((one) => [one.id, one]));
  const released = (p: Payment) => local.get(p.id)?.held === false;
  const shared = (entry: U.Entry) => unknown.some((p) => exact(p.notes, entry));
  const known = list.map((p) => {
    if (p.state !== "open") return p;
    const notes = p.notes ?? local.get(p.id)?.notes ?? null;
    const { action } = p.order;
    // 6,000 slots allow for a 15-minute send even if the sent marker was lost.
    const bounded = action === "send" || action === "deposit";
    const landBy = p.landBy ?? (released(p) && bounded ? slot + 6000n : null);
    return notes === p.notes && landBy === p.landBy
      ? p
      : { ...p, notes, landBy };
  });
  return known.map((p): Payment => {
    if (p.state !== "open") return p;
    const { notes, landBy } = p;
    const past = landBy !== null && view.through >= landBy;
    const available = plain.filter((m) => !taken.has(m.entry.transaction));
    const similar = available.filter((m) => alike(p, m));
    let match = numbered.get(p.id);
    if (p.order.action !== "deposit")
      match ??= similar.find((m) => exact(notes, m.entry) && !shared(m.entry));
    else if (released(p) || past) match ??= similar.at(-1);
    if (match !== undefined) {
      const { transaction } = match.entry;
      if (taken.has(transaction)) return p;
      if (
        !numbered.has(p.id) &&
        known.some(
          (other) =>
            other.state === "open" &&
            !same(p.order, other.order) &&
            alike(other, match) &&
            (other.notes === null || exact(other.notes, match.entry)),
        )
      )
        return p;
      taken.add(transaction);
      return { ...p, state: "paid", transaction };
    }
    if (similar.length > 0) return p;
    if (
      notes !== null &&
      available.some(
        (m) => m.entry.spent.some((n) => notes.includes(n.id)) && fits(p, m),
      )
    )
      return p;
    const used = notes?.some((id) => spentIds.has(id)) ?? false;
    return used || past ? { ...p, state: "not-paid" } : p;
  });
}

function same(a: U.Order, b: U.Order) {
  if (a.action !== b.action) return false;
  if (a.action === "merge" || b.action === "merge") return true;
  if (a.amount.raw !== b.amount.raw) return false;
  return a.action === "deposit" || a.to === b.to;
}
function outgoing(order: U.Order, { entry, net, deposit }: Movement) {
  if (order.action === "merge") return false;
  const amount = order.amount.raw;
  if (order.action === "deposit") return deposit !== null && deposit >= amount;
  if (net < amount) return false;
  if (order.action === "withdraw")
    return transfer(entry, "out", order.to) !== null;
  return entry.public === null;
}
function adds(next: List, previous: List) {
  const known = paymentIds(previous);
  return next.some((p) => !known.has(p.id));
}

const diskTimeout = 3000;
const lists = new WeakMap<AbortSignal, ReturnType<typeof createPayments>>();

export function openPayments(umbra: U.Umbra, room: Room, token: string) {
  const existing = lists.get(room.signal);
  if (existing !== undefined) return existing;
  const list = createPayments(umbra, room, token);
  lists.set(room.signal, list);
  return list;
}

function createPayments(umbra: U.Umbra, room: Room, token: string) {
  const { box, signal, address } = room;
  const clear = { held: false, behind: false, unsaved: false };
  const idle = { ...clear, behind: true, paying: false };
  const initial = { ...idle, isNew: false, payments: null };
  let state: State = { ...initial, payments: [] };
  // What counts now, and what is on the disk. They differ while saving fails.
  let list: List = [];
  let saved: List | null = [];
  let remembered = { ...clear };
  let through = 0n;
  let floor: bigint | undefined;
  let releasedAt: bigint | undefined;
  let history: readonly Movement[] = [];
  let queue: Promise<unknown> | undefined;
  let waiting: Promise<unknown> | undefined;
  const listeners = new Set<() => void>();
  const offers = new WeakMap<Offer, Offer & { order: U.Order }>();
  const unanswered: U.Result = { state: "unknown" };
  const exit = (o: U.Order) =>
    o.action === "merge" || (o.action === "withdraw" && o.to === address);

  function lock() {
    list = [];
    state = initial;
    history = [];
    queue = undefined;
    listeners.clear();
  }
  if (signal.aborted) lock();
  else signal.addEventListener("abort", lock, { once: true });

  function show(change: Partial<State>) {
    if (signal.aborted) return;
    state = { ...state, ...change };
    for (const listen of listeners) {
      try {
        listen();
      } catch {
        // A broken screen must not stop a payment.
      }
    }
  }
  async function load() {
    if (signal.aborted) return;
    try {
      check(box !== undefined);
      const value = await wait(box.read("payments"), () => null, diskTimeout);
      const isNew = value === undefined;
      list = isNew ? [] : readList(value);
      saved = list;
      show({ payments: list, isNew });
    } catch {
      saved = null;
      show({ payments: null, unsaved: true });
    }
  }

  async function wait<T, S>(work: Promise<T>, stopped: () => S, ms?: number) {
    const end = Promise.withResolvers<S>();
    const stop = () => end.resolve(stopped());
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop);
    const timer = ms === undefined ? undefined : setTimeout(stop, ms);
    try {
      return await Promise.race([end.promise, work]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
  }
  async function response<T>(call: () => Promise<T>) {
    if (signal.aborted) return null;
    try {
      return await call();
    } catch {
      return null;
    }
  }
  function query<T>(call: () => Promise<T>) {
    return wait(response(call), () => null, 10_000);
  }
  function run<T>(work: () => Promise<T>, failed: T) {
    queue ??= Promise.resolve().then(load);
    const done = queue.then(async () => (await response(work)) ?? failed);
    queue = done;
    return wait<T, "locked">(done, () => "locked");
  }

  /** Unless it's required, what can't be saved still counts. */
  async function save(next: List, required = false) {
    const timeout = new AbortController();
    const limit = AbortSignal.any([signal, timeout.signal]);
    const write = response(async () => {
      if (saved === null || box === undefined) return false;
      await box.write("payments", next.map(store), limit);
      if (limit.aborted) void run(() => save(list), false);
      return true;
    });
    const done = await wait(write, () => timeout.abort(), diskTimeout);
    signal.throwIfAborted();
    const worked = done === true;
    if (adds(next, saved ?? [])) remembered.unsaved = !worked;
    if (worked) saved = next;
    if (worked || !required) list = next;
    show({ payments: saved === null ? null : list, unsaved: !worked });
    return worked;
  }

  async function settle() {
    const view = await query(() => umbra.account());
    const rules = await query(() => umbra.rules());
    signal.throwIfAborted();
    through = view?.through ?? through;
    let held = state.held;
    let next = list;
    let behind = true;
    // A slot older than the history can't say what time it is.
    if (view !== null && rules !== null && rules.slot >= through) {
      const known = paymentIds(list);
      const unknown = view.payments.filter((p) => !known.has(p.id));
      const holding = unknown.some((p) => p.held);
      releasedAt = held && !holding ? (releasedAt ?? rules.slot) : undefined;
      held = holding || (releasedAt !== undefined && view.through < releasedAt);
      floor ??= rules.slot;
      behind = view.through < floor;
      if (!behind) {
        floor = view.through;
        const read = readHistory(view, address, token);
        history = read.movements;
        next = judge(list, view, unknown, rules.slot, read);
      }
    }
    if (state.unsaved || next.some((p, i) => p !== list[i])) await save(next);
    show({ behind, held });
  }

  function review(order: U.Order) {
    const flags = { ...clear };
    const wayOut = exit(order);
    for (const key of warnings) {
      if (wayOut) flags[key] = state[key] || remembered[key];
      else if (state[key]) return key;
    }
    const related = list.filter((p) => same(p.order, order));
    const open = related.filter((p) => p.state === "open");
    if (!wayOut && open.length > 0) return "open";
    const taken = claimed(list);
    const unknown = history
      .filter((m) => !taken.has(m.entry.transaction) && outgoing(order, m))
      .map(({ entry }) => entry);
    const paid = related.filter((p) => p.state === "paid");
    return { ...flags, open, paid, unknown };
  }
  async function ask(order: U.Order): Promise<Asked> {
    await settle();
    const now = review(order);
    if (typeof now === "string") return now;
    const quote = await query(() => umbra.quote(structuredClone(order)));
    if (quote === null) return "unavailable";
    if (typeof quote === "string") return quote;
    const offer = structuredClone({ quote, ...now });
    offers.set(offer, { order, quote, ...now });
    return offer;
  }

  async function apply(id: U.PaymentId, result: U.Result, sent: bigint) {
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
      if (p.landBy === null ? landBy >= sent : landBy > p.landBy)
        await save(list.with(i, { ...p, landBy }));
    }
    return result;
  }
  async function pay(offer: Offer, text?: string): Promise<Answer> {
    await settle();
    const seen = offers.get(offer);
    if (seen === undefined) return "changed";
    const { order, quote } = seen;
    const now = review(order);
    if (typeof now === "string") return now;
    const fresh = warnings.filter((key) => now[key] && !seen[key]);
    for (const key of fresh) remembered[key] = true;
    const known = new Set(seen.unknown.map((e) => e.transaction));
    if (
      fresh.length > 0 ||
      adds(now.open, seen.open) ||
      adds(now.paid, seen.paid) ||
      now.unknown.some((e) => !known.has(e.transaction))
    )
      return "changed";
    const told = await query(() => umbra.rules());
    if (told === null) return { state: "untouched", reason: "unavailable" };
    const slot = told.slot > through ? told.slot : through;
    if (!U.quoteMatches(quote, order, { ...told, slot })) {
      const reason = slot > quote.expires ? "quote-expired" : "terms-changed";
      return { state: "untouched", reason };
    }
    const id = crypto.randomUUID();
    const { leaves, arrives, landBy } = quote;
    const since = state.behind ? slot : through;
    const terms = { order, leaves, arrives, landBy, since };
    const entry: Payment = { ...terms, id, state: "open", notes: null };
    const required = !seen.unsaved;
    const written = await save([...list, entry], required);
    if (!written && required) return exit(order) ? "changed" : "unsaved";
    signal.throwIfAborted();
    if (exit(order)) remembered = { ...clear };
    offers.delete(offer);
    const pending = response(() => umbra.pay(quote, id, text));
    const result = await wait(pending, () => null, 120_000);
    if (result !== null) return apply(id, result, slot);
    void pending.then((late) =>
      late === null ? undefined : run(() => apply(id, late, slot), unanswered),
    );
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
      if (state.paying) return;
      waiting ??= run(async () => {
        waiting = undefined;
        if (!state.paying) await settle();
      }, undefined);
      await waiting;
    },
    /** Settles, then asks Umbra for a quote. */
    async ask(order: U.Order): Promise<Asked> {
      if (state.paying) return "paying";
      try {
        const asked = readOrder(storeOrder(order));
        return await run(() => ask(asked), "unavailable");
      } catch {
        return "unavailable";
      }
    },
    /** Pays an offer once. "changed": something about it is new, so ask again. */
    async pay(offer: Offer, text?: string): Promise<Answer> {
      if (state.paying) return "paying";
      show({ paying: true });
      const done = run(() => pay(offer, text), unanswered);
      return done.finally(() => show({ paying: false }));
    },
    /** Forgets a payment that is "not-paid". */
    async dismiss(id: U.PaymentId) {
      await run(async () => {
        const i = list.findIndex((p) => p.id === id && p.state === "not-paid");
        if (i >= 0) await save(list.toSpliced(i, 1));
      }, undefined);
    },
  };
}
