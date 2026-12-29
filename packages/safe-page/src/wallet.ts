import { getWallets } from "@wallet-standard/app";

type Ending = "declined" | "failed" | "switched" | "disconnected";
type Last = { wallet: string; how: Ending };
export type WalletState =
  | { step: "choose"; wallets: readonly string[]; last?: Last }
  | { step: "asking"; wallet: string }
  | { step: "connected"; wallet: string; address: string }
  | { step: "twins"; wallet: string };

const names = ["Phantom", "Backpack", "Solflare"];
const base58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function attempt<T>(read: () => T) {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

function find(items: unknown, match: (item: unknown) => boolean): unknown {
  if (!Array.isArray(items)) return undefined;
  return Array.prototype.find.call(items, match);
}

const solanaChain = (id: unknown) =>
  typeof id === "string" && id.startsWith("solana:");

function solana(value: unknown) {
  return find(field(value, "chains"), solanaChain) !== undefined;
}

function addressOf(wallet: unknown) {
  return attempt(() => {
    const address = field(find(field(wallet, "accounts"), solana), "address");
    if (typeof address !== "string" || !base58.test(address)) return undefined;
    return address;
  });
}

function method(target: unknown, key: string) {
  const fn = field(target, key);
  if (typeof fn !== "function") return undefined;
  return (...args: unknown[]): unknown => Reflect.apply(fn, target, args);
}

function isPromise(value: unknown): value is PromiseLike<unknown> {
  return attempt(() => typeof field(value, "then")) === "function";
}

function features(wallet: unknown) {
  const all = field(wallet, "features");
  const connect = method(field(all, "standard:connect"), "connect");
  const on = method(field(all, "standard:events"), "on");
  if (connect === undefined || on === undefined) return undefined;
  return { wallet, connect, on };
}

function accountsChanged(event: unknown) {
  if (typeof event !== "object" || event === null) return false;
  return attempt(() => "accounts" in event) === true;
}

export function watchWallets() {
  const registry = getWallets();
  let entries = new Map<string, ReturnType<typeof features>>();
  const listeners = new Set<() => void>();
  let wallets: string[] = [];
  let current: WalletState = { step: "choose", wallets };
  const state = () => current;
  let off: (() => void) | undefined;

  function publish(next: WalletState, unsubscribe?: () => void) {
    if (current.step === "twins") return;
    current = next;
    const remove = off;
    off = unsubscribe;
    if (remove !== undefined) attempt(remove);
    for (const listener of listeners) listener();
  }

  function finish(how?: Ending) {
    if (current.step !== "asking" && current.step !== "connected") return;
    const next: WalletState = { step: "choose", wallets };
    if (how !== undefined) next.last = { wallet: current.wallet, how };
    publish(next);
  }

  function refresh() {
    if (current.step === "twins") return;
    const previous = entries;
    const next: typeof entries = new Map();
    for (const wallet of registry.get()) {
      const name = attempt(() => (solana(wallet) ? wallet.name : undefined));
      if (name === undefined || !names.includes(name)) continue;
      if (next.has(name)) {
        publish({ step: "twins", wallet: name });
        return;
      }
      const entry = attempt(() => features(wallet));
      next.set(name, entry);
    }
    if (previous !== entries) return;
    entries = next;
    wallets = names.filter((name) => next.get(name) !== undefined);
    if (current.step === "choose") {
      if (wallets.join() !== current.wallets.join())
        publish({ ...current, wallets });
    } else {
      const { wallet } = current;
      if (next.get(wallet)?.wallet !== previous.get(wallet)?.wallet)
        finish("disconnected");
    }
  }

  function check() {
    if (current.step !== "connected") return;
    const connected = current;
    const address = addressOf(entries.get(connected.wallet)?.wallet);
    if (current === connected && address !== connected.address)
      finish(address === undefined ? "disconnected" : "switched");
  }

  async function ask(wallet: string) {
    const entry = entries.get(wallet);
    if (state().step !== "choose" || entry === undefined) return;
    const request: WalletState = { step: "asking", wallet };
    publish(request);
    if (current !== request) return;
    const pending = attempt(entry.connect);
    if (!isPromise(pending)) {
      if (current === request) finish("failed");
      return;
    }
    let answer: unknown;
    try {
      answer = await pending;
    } catch (error) {
      if (current !== request) return;
      const code = attempt(() => field(error, "code"));
      if (current === request) finish(code === 4001 ? "declined" : "failed");
      return;
    }
    if (current !== request) return;
    let connected: WalletState | undefined;
    const change = (event: unknown) => {
      if (current === connected && accountsChanged(event)) check();
    };
    const remove = attempt(() => entry.on("change", change));
    if (typeof remove === "function") {
      const unsubscribe = (): unknown => Reflect.apply(remove, undefined, []);
      const address = addressOf(entry.wallet);
      const matches = (account: unknown) =>
        field(account, "address") === address;
      const match = attempt(() => find(field(answer, "accounts"), matches));
      if (current === request && address !== undefined && match !== undefined) {
        connected = { step: "connected", wallet, address };
        publish(connected, unsubscribe);
        return;
      }
      attempt(unsubscribe);
    }
    if (current === request) finish("failed");
  }

  registry.on("register", refresh);
  registry.on("unregister", refresh);
  refresh();
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
  return {
    state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    choose: (wallet: string) => void ask(wallet),
    cancel: () => finish(),
  };
}
