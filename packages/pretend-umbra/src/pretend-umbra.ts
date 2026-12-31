import { usdcUnits } from "@obscura/money";
import {
  type Action,
  type Entry,
  type Note,
  noteValue,
  type Order,
  packMessage,
  type PaymentId,
  type Quote,
  type Refusal,
  type Result,
  type Rules,
  type Umbra,
  type WalletAddress,
} from "@obscura/umbra";

export type Settings = Readonly<{
  landBy: "before" | "with-answer" | "never";
  messages: "sends" | "all";
  showsPayer: boolean;
  keepsStopped: boolean;
  parallel: boolean;
  registeringNeedsSol: boolean;
  picks: "fresh" | "largest";
}>;

export type Fate = Readonly<
  { again?: "same-notes" | "other-notes" } & (
    | { answer: "moved"; lands: bigint }
    | { answer: "pending" | "failed" | "none"; lands: bigint | null }
  )
>;

type Conditions = {
  behind: bigint;
  paused: readonly Action[];
  unreachable: boolean;
  refused: readonly string[];
  declines: boolean;
};

type Changes = Partial<Conditions> & {
  terms?: { [K in Action]?: Partial<Rules[K]> };
};

type Sending = {
  end: bigint;
  landed: bigint | null;
  transaction: string;
};

type Reservation = {
  id: PaymentId;
  tab: Umbra;
  notes: Note[];
  sent: Sending | null;
};

type Computer = {
  payments: Reservation[];
};

type Person = {
  wallet: string;
  address: string;
  sol: boolean;
  registered: bigint | null;
  keys: number;
  history: Entry[];
  issued: Set<string>;
  computers: Map<string, Computer>;
};

type Plan = {
  quote: Quote;
  notes: Note[];
  receiver: Person | null;
};

type Step = "proving" | "sent";
type Hook = () => void | Promise<void>;

const windows = {
  register: 300n,
  deposit: 300n,
  send: 4200n,
  withdraw: 20000n,
  merge: 20000n,
};

const network = "devnet";
const token = "usdc";
const prefix = `nimbus_${network}_`;
const maxNotes = 3;
const relayerFee = usdcUnits(150000n);
const minimum = usdcUnits(1000n);
const defaults: Settings = {
  landBy: "never",
  messages: "sends",
  showsPayer: false,
  keepsStopped: false,
  parallel: true,
  registeringNeedsSol: true,
  picks: "fresh",
};

function closed() {
  return new Promise<never>(() => {});
}

function untouched(reason: Refusal): Result {
  return { state: "untouched", reason };
}

function addressName(value: string, start: string) {
  if (!value.startsWith(start)) return null;
  const name = value.slice(start.length);
  return /^[a-zA-Z0-9_-]+$/.test(name) ? name : null;
}

function sum(notes: readonly Note[]) {
  return notes.reduce((units, note) => units + note.units, 0n);
}

function quoteText(quote: Quote) {
  return JSON.stringify(quote, (_, value: unknown) => {
    if (typeof value === "bigint") return value.toString();
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b)),
    );
  });
}

export function pretendUmbra(settings: Partial<Settings> = {}) {
  const options = { ...defaults, ...settings };
  const conditions: Conditions = {
    behind: 0n,
    paused: [],
    unreachable: false,
    refused: [],
    declines: false,
  };
  let terms: Pick<Rules, Action> = {
    deposit: { relayerFee, minimum },
    send: { relayerFee, minimum, rate: 10n },
    withdraw: { relayerFee, minimum, rate: 30n },
    merge: { relayerFee },
  };
  const people = new Map<string, Person>();
  const wallets = new Map<string, bigint>();
  const spent = new Map<string, bigint>();
  const resent = new WeakSet<Note>();
  const tabs = new Map<Umbra, Computer>();
  const hooks: Record<Step, Hook[]> = { proving: [], sent: [] };
  const fates: Fate[] = [];
  const events: { slot: bigint; land: () => void }[] = [];
  let slot = 1000n;
  let fees = 0n;
  let sendings = 0;
  let notes = 0;
  let transactions = 0;

  function person(name: string) {
    const found = people.get(name);
    if (found === undefined) throw new Error("Join before opening an account");
    return found;
  }

  function walletUnits(wallet: string) {
    return wallets.get(wallet) ?? 0n;
  }

  function through() {
    return slot - conditions.behind;
  }

  function registered(owner: Person, at: bigint) {
    return owner.registered !== null && owner.registered <= at;
  }

  function held({ sent, tab, notes: inputs }: Reservation) {
    return (
      !inputs.some(used) &&
      (sent === null ? tabs.has(tab) : sent.landed === null && slot <= sent.end)
    );
  }

  function unused(history: Entry[], at: bigint) {
    return history
      .flatMap((entry) => entry.received)
      .filter((note) => {
        const spentAt = spent.get(note.id);
        return spentAt === undefined || spentAt > at;
      });
  }

  function visible(owner: Person) {
    return owner.history.filter((entry) => entry.slot <= through());
  }

  function usable(owner: Person, note: Note) {
    return (
      noteValue(note, { owner: owner.address, network, token }, slot) !== null
    );
  }

  function used(input: Note) {
    return spent.has(input.id);
  }

  function select(
    owner: Person,
    computer: Computer,
    needed: bigint | null,
    own?: Reservation,
  ) {
    if (own !== undefined) {
      if (own.notes.some((input) => !usable(owner, input)))
        return needed === null ? "nothing-to-merge" : "not-enough";
      return own.notes;
    }
    if (needed === 0n) return [];
    const all = unused(visible(owner), through())
      .filter((note) => usable(owner, note))
      .toSorted((a, b) =>
        a.units === b.units ? 0 : a.units > b.units ? -1 : 1,
      );
    const reserved = new Set(
      computer.payments.filter(held).flatMap((p) => p.notes),
    );
    const free = all.filter((note) => !reserved.has(note));
    function pick(candidates: Note[]) {
      const largest = candidates.slice(0, maxNotes);
      if (needed === null) return largest.length >= 2 ? largest : null;
      const picked: Note[] = [];
      for (const note of largest) {
        picked.push(note);
        if (sum(picked) >= needed) return picked;
      }
      return null;
    }
    if (options.picks === "fresh") {
      const taken = new Set(
        [...owner.computers.values()].flatMap((device) =>
          device.payments.flatMap((p) => p.notes),
        ),
      );
      const fresh = pick(
        free.filter((note) => !taken.has(note) && !resent.has(note)),
      );
      if (
        fresh !== null &&
        (needed !== null || sum(fresh) > terms.merge.relayerFee.raw)
      )
        return fresh;
    }
    const picked = pick(free);
    if (picked !== null) return picked;
    if (pick(all) !== null) return "busy";
    if (needed === null) return "nothing-to-merge";
    return sum(free) >= needed ? "too-many-notes" : "not-enough";
  }

  function calculate(
    owner: Person,
    computer: Computer,
    order: Order,
    own?: Reservation,
  ): Plan | Refusal {
    const { action } = order;
    if (conditions.unreachable) return "unavailable";
    if (conditions.paused.includes(action)) return "paused";
    if (!registered(owner, slot)) return "not-registered";
    let receiver: Person | null = null;
    if (action === "deposit" || action === "send") {
      if (order.to.startsWith("nimbus_") && !order.to.startsWith(prefix))
        return "wrong-network";
      const name = addressName(order.to, prefix);
      if (name === null) return "bad-address";
      receiver = people.get(name) ?? null;
      if (receiver === null || !registered(receiver, slot))
        return "recipient-not-registered";
    }
    if (
      action === "withdraw" &&
      addressName(order.to, "wallet_") === null &&
      !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(order.to)
    )
      return "bad-address";
    if (
      (action === "deposit" && conditions.refused.includes(owner.wallet)) ||
      (action === "withdraw" && conditions.refused.includes(order.to))
    )
      return "screening";

    const fee = terms[action].relayerFee;
    const needed =
      action === "merge"
        ? null
        : order.amount.raw + (action === "deposit" ? 0n : fee.raw);
    let inputs: Note[] = [];
    if (action === "deposit") {
      if (walletUnits(owner.wallet) < order.amount.raw) return "not-enough";
    } else {
      const selected = select(owner, computer, needed, own);
      if (typeof selected === "string") return selected;
      inputs = selected;
    }
    const protocol =
      action === "send" || action === "withdraw"
        ? (order.amount.raw * terms[action].rate + 9999n) / 10000n
        : 0n;
    const leaves = needed ?? sum(inputs);
    if (BigInt.asUintN(64, leaves) !== leaves) return "not-enough";
    const arrives = leaves - fee.raw - protocol;
    if (arrives <= 0n) return "nothing-arrives";
    if (action !== "merge" && arrives < terms[action].minimum.raw)
      return "below-minimum";
    const expires = slot + (action === "deposit" ? 830n : 280n);
    return {
      quote: {
        order,
        leaves: usdcUnits(leaves),
        protocolFee: usdcUnits(protocol),
        relayerFee: fee,
        arrives: usdcUnits(arrives),
        expires,
        landBy: options.landBy === "before" ? expires + windows[action] : null,
      },
      notes: inputs,
      receiver,
    };
  }

  function check(
    owner: Person,
    computer: Computer,
    offer: Quote,
    own?: Reservation,
  ) {
    if (own !== undefined && own.notes.some(used)) return "note-used";
    if (slot > offer.expires) return "quote-expired";
    const plan = calculate(owner, computer, offer.order, own);
    if (typeof plan === "string") return plan;
    const fresh = plan.quote;
    if (
      offer.leaves.raw !== fresh.leaves.raw ||
      offer.protocolFee.raw !== fresh.protocolFee.raw ||
      offer.relayerFee.raw !== fresh.relayerFee.raw ||
      offer.arrives.raw !== fresh.arrives.raw ||
      !owner.issued.has(quoteText(offer))
    )
      return "terms-changed";
    return plan;
  }

  function createNote(
    owner: Person,
    units: bigint,
    change: Partial<Omit<Note, "id">> = {},
  ): Note {
    return {
      owner: owner.address,
      network,
      token,
      zone: 0,
      opens: slot,
      closes: null,
      units,
      ...change,
      id: String(++notes),
    };
  }

  function settle(
    owner: Person,
    plan: Plan,
    bytes: Uint8Array | null,
    transaction: string,
  ) {
    const { quote, notes: inputs, receiver } = plan;
    const { order, leaves, arrives } = quote;
    const { action } = order;
    if (inputs.some((input) => used(input) || !usable(owner, input)))
      return false;
    let transfer: Entry["public"] = null;
    if (action === "deposit") {
      const balance = walletUnits(owner.wallet);
      if (balance < leaves.raw) return false;
      wallets.set(owner.wallet, balance - leaves.raw);
      transfer = {
        direction: "in",
        wallet: owner.wallet,
        token,
        units: leaves.raw,
      };
    }
    if (action === "withdraw") {
      wallets.set(order.to, walletUnits(order.to) + arrives.raw);
      transfer = {
        direction: "out",
        wallet: order.to,
        token,
        units: arrives.raw,
      };
    }
    for (const input of inputs) spent.set(input.id, slot);
    fees += quote.protocolFee.raw + quote.relayerFee.raw;
    const received: Note[] = [];
    const change = sum(inputs) - leaves.raw;
    if (change > 0n) received.push(createNote(owner, change));
    const entry = {
      transaction,
      slot,
      public: transfer,
      message: bytes,
      payer: null,
    };
    if (receiver !== null && receiver !== owner) {
      receiver.history.push({
        ...entry,
        spent: [],
        received: [createNote(receiver, arrives.raw)],
        payer: options.showsPayer && action === "send" ? owner.address : null,
      });
    } else if (receiver === owner || action === "merge") {
      received.push(createNote(owner, arrives.raw));
    }
    owner.history.push({
      ...entry,
      spent: inputs,
      received,
      // Umbra lets the payer read back only the first 44 message bytes.
      message: receiver === owner ? bytes : (bytes?.slice(0, 44) ?? null),
    });
    return true;
  }

  function advance(until: bigint) {
    while (events[0] !== undefined && events[0].slot <= until) {
      slot = events[0].slot;
      events.shift()?.land();
    }
    if (slot < until) slot = until;
  }

  function schedule(
    owner: Person,
    end: bigint,
    at: bigint | null,
    plan: Plan | null,
    bytes: Uint8Array | null,
  ) {
    sendings++;
    const sent: Sending = {
      end,
      landed: null,
      transaction: String(++transactions),
    };
    if (at !== null) {
      events.push({
        slot: at,
        land() {
          if (plan === null) {
            if (owner.registered !== null) return;
            owner.registered = slot;
          } else if (!settle(owner, plan, bytes, sent.transaction)) return;
          sent.landed = slot;
        },
      });
      events.sort((a, b) => Number(a.slot - b.slot));
    }
    return sent;
  }

  async function open(name: string, device = "laptop"): Promise<Umbra> {
    const owner = person(name);
    const computer: Computer = owner.computers.get(device) ?? { payments: [] };
    owner.computers.set(device, computer);

    function active() {
      if (!tabs.has(app)) throw new Error("Closed tab");
    }

    function registration(): Refusal | null {
      if (options.registeringNeedsSol && !owner.sol) return "needs-sol";
      if (owner.registered !== null) return "already-registered";
      if (conditions.declines) return "declined";
      if (conditions.unreachable) return "unavailable";
      return null;
    }

    function busy(proof: "before" | "after") {
      if (options.parallel) return false;
      for (const other of owner.computers.values()) {
        const local = other === computer && proof === "before";
        if (other.payments.some((p) => (local || p.sent !== null) && held(p)))
          return true;
      }
      return false;
    }

    async function send(
      plan: Plan | null = null,
      bytes: Uint8Array | null = null,
      reservation?: Reservation,
    ): Promise<Result> {
      const fate = fates.shift() ?? { answer: "moved", lands: 5n };
      const action = plan?.quote.order.action ?? "register";
      const end = slot + windows[action];
      const at = fate.lands === null ? null : slot + fate.lands;
      if (at !== null && (at <= slot || at > end))
        throw new Error("Landing outside window");
      let repeat: Plan | null = null;
      if (fate.again === "other-notes" && plan !== null) {
        const next = calculate(owner, computer, plan.quote.order);
        if (typeof next === "string") throw new Error("No other notes");
        repeat = next;
        for (const note of repeat.notes) resent.add(note);
      }
      const sent = schedule(owner, end, at, plan, bytes);
      if (reservation !== undefined) reservation.sent = sent;
      if (repeat !== null) schedule(owner, end, at, repeat, bytes);
      else if (fate.again !== undefined) sendings++;
      await hooks.sent.shift()?.();
      if (!tabs.has(app)) return closed();
      if (fate.answer === "none") return { state: "unknown" };
      if (fate.answer === "moved" && at !== null) {
        advance(at);
        if (sent.landed !== null)
          return { state: "moved", transaction: sent.transaction };
      }
      return {
        state: "pending",
        landBy: options.landBy === "never" ? null : end,
      };
    }

    const app: Umbra = {
      address: owner.address,
      async rules() {
        active();
        return conditions.unreachable
          ? null
          : structuredClone({ ...terms, slot, paused: conditions.paused });
      },
      async register() {
        active();
        const reason = registration();
        if (reason !== null) return untouched(reason);
        await hooks.proving.shift()?.();
        if (!tabs.has(app)) return closed();
        const refusal = registration();
        if (refusal !== null) return untouched(refusal);
        const result = await send();
        return tabs.has(app) ? result : closed();
      },
      async quote(order) {
        active();
        const plan = calculate(owner, computer, order);
        if (typeof plan === "string") return plan;
        const quote = structuredClone(plan.quote);
        owner.issued.add(quoteText(quote));
        return quote;
      },
      async pay(quote, id, text) {
        active();
        const bytes = packMessage(id, text);
        if (typeof bytes === "string") return untouched(bytes);
        const offer = structuredClone(quote);
        const { action } = offer.order;
        const messages = action === "send" || options.messages === "all";
        if (!messages && text !== undefined) return untouched("no-messages");
        const plan = check(owner, computer, offer);
        if (typeof plan === "string") return untouched(plan);
        if (busy("before")) return untouched("busy");
        const keys = plan.receiver?.keys;
        const reservation: Reservation = {
          id,
          tab: app,
          notes: plan.notes,
          sent: null,
        };
        computer.payments.push(reservation);
        await hooks.proving.shift()?.();
        if (!tabs.has(app)) return closed();
        const fresh = check(owner, computer, offer, reservation);
        function refuse(reason: Refusal) {
          computer.payments.splice(computer.payments.indexOf(reservation), 1);
          return untouched(reason);
        }
        if (typeof fresh === "string") return refuse(fresh);
        if (plan.receiver?.keys !== keys) return refuse("recipient-changed");
        if (action === "deposit" && conditions.declines)
          return refuse("declined");
        if (busy("after")) return refuse("busy");
        const result = await send(plan, messages ? bytes : null, reservation);
        return tabs.has(app) ? result : closed();
      },
      async account() {
        active();
        if (conditions.unreachable) return null;
        const history = visible(owner);
        return structuredClone({
          registered: registered(owner, through()),
          through: through(),
          notes: unused(history, through()),
          payments: computer.payments.map((p) => ({
            id: p.id,
            notes: p.notes.map((input) => input.id),
            held: held(p),
          })),
          history: history.toReversed(),
        });
      },
    };
    tabs.set(app, computer);
    return app;
  }

  return {
    network,
    token,
    open,
    async join(
      name: string,
      {
        units,
        sol = true,
        wallet: supplied,
      }: { units: bigint; sol?: boolean; wallet?: WalletAddress },
    ) {
      const existing = people.get(name);
      const wallet = existing?.wallet ?? supplied ?? `wallet_${name}`;
      const address = prefix + name;
      if (existing === undefined) {
        people.set(name, {
          wallet,
          address,
          sol,
          registered: null,
          keys: 0,
          history: [],
          issued: new Set(),
          computers: new Map(),
        });
      } else existing.sol ||= sol;
      wallets.set(wallet, walletUnits(wallet) + units);
      return { wallet, address };
    },
    async close(app: Umbra) {
      const computer = tabs.get(app);
      if (computer === undefined) throw new Error("Closed tab");
      tabs.delete(app);
      if (options.keepsStopped) return;
      computer.payments = computer.payments.filter(
        (p) => p.sent !== null || p.tab !== app,
      );
    },
    async wait(slots: bigint) {
      advance(slot + slots);
    },
    async next(fate: Fate) {
      fates.push({ ...fate });
    },
    async during(step: Step, act: Hook) {
      hooks[step].push(act);
    },
    async forget() {
      fates.length = 0;
      hooks.proving.length = 0;
      hooks.sent.length = 0;
    },
    async set(changes: Changes) {
      const { terms: update, ...change } = structuredClone(changes);
      Object.assign(conditions, change);
      if (update !== undefined) {
        terms = {
          deposit: { ...terms.deposit, ...update.deposit },
          send: { ...terms.send, ...update.send },
          withdraw: { ...terms.withdraw, ...update.withdraw },
          merge: { ...terms.merge, ...update.merge },
        };
      }
    },
    async rotate(name: string) {
      person(name).keys++;
    },
    async arrive(
      name: string,
      change?: Partial<Omit<Note, "id">>,
      message?: Uint8Array,
    ) {
      const owner = person(name);
      owner.history.push({
        transaction: String(++transactions),
        slot,
        spent: [],
        received: [createNote(owner, 5_000000n, change)],
        public: null,
        message: message === undefined ? null : new Uint8Array(message),
        payer: null,
      });
    },
    async walletUnits(wallet: string) {
      return walletUnits(wallet);
    },
    async sendings() {
      return sendings;
    },
    async total() {
      let units = fees;
      for (const value of wallets.values()) units += value;
      for (const owner of people.values()) {
        units += sum(
          unused(owner.history, slot).filter((input) =>
            usable(owner, { ...input, opens: slot, closes: null }),
          ),
        );
      }
      return units;
    },
  };
}
