import { getWallets, type Wallets } from "@wallet-standard/app";

type Ending = "declined" | "failed" | "switched" | "disconnected";
type Last = { wallet: string; how: Ending };
export type WalletState =
  | { step: "choose"; wallets: readonly string[]; last?: Last }
  | { step: "asking"; wallet: string }
  | { step: "connected"; wallet: string; address: string }
  | { step: "twins"; wallet: string };

type Wallet = ReturnType<Wallets["get"]>[number];
type Change = (event: object) => void;
type Usable = Wallet & {
  features: {
    "standard:connect": { connect(): Promise<Pick<Wallet, "accounts">> };
    "standard:events": { on(event: "change", listener: Change): () => void };
  };
};

const names = ["Phantom", "Backpack", "Solflare"];
const base58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function attempt<T>(read: () => T) {
  try {
    return read();
  } catch {
    return undefined;
  }
}

const field = (obj: unknown, key: string): unknown =>
  typeof obj === "object" && obj !== null ? Reflect.get(obj, key) : undefined;

const usable = (wallet: Wallet): wallet is Usable =>
  typeof field(wallet.features["standard:connect"], "connect") === "function" &&
  typeof field(wallet.features["standard:events"], "on") === "function";

const solana = ({ chains }: Pick<Wallet, "chains">) =>
  chains.some((chain) => chain.startsWith("solana:"));

function addressOf(wallet: Wallet | undefined) {
  const value = attempt(() => wallet?.accounts.find(solana)?.address);
  return typeof value === "string" && base58.test(value) ? value : undefined;
}

export function watchWallets() {
  const registry = getWallets();
  let entries = new Map<string, Usable | undefined>();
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
      const entry = attempt(() => (usable(wallet) ? wallet : undefined));
      next.set(name, entry);
    }
    if (previous !== entries) return;
    entries = next;
    wallets = names.filter((name) => next.get(name) !== undefined);
    if (current.step === "choose") {
      if (wallets.join() !== current.wallets.join())
        publish({ ...current, wallets });
    } else if (next.get(current.wallet) !== previous.get(current.wallet))
      finish("disconnected");
  }

  function check() {
    if (current.step !== "connected") return;
    const connected = current;
    const address = addressOf(entries.get(connected.wallet));
    if (current === connected && address !== connected.address)
      finish(address === undefined ? "disconnected" : "switched");
  }

  async function ask(name: string) {
    const wallet = entries.get(name);
    if (state().step !== "choose" || wallet === undefined) return;
    const request: WalletState = { step: "asking", wallet: name };
    publish(request);
    if (current !== request) return;
    try {
      const answer = await wallet.features["standard:connect"].connect();
      if (current !== request) return;
      const addresses = Array.from(answer.accounts, ({ address }) => address);
      if (current !== request) return;
      let connected: WalletState | undefined;
      const change: Change = (event) => {
        if (current !== connected) return;
        if (attempt(() => "accounts" in event) === true) check();
      };
      const remove = wallet.features["standard:events"].on("change", change);
      const address = addressOf(wallet);
      const held = address !== undefined && addresses.includes(address);
      if (current === request && held && typeof remove === "function") {
        connected = { step: "connected", wallet: name, address };
        publish(connected, remove);
      } else {
        attempt(remove);
        if (current === request) finish("failed");
      }
    } catch (error) {
      if (current !== request) return;
      const code = attempt(() => field(error, "code"));
      if (current === request) finish(code === 4001 ? "declined" : "failed");
    }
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
