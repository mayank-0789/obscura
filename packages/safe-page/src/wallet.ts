import { getWallets, type Wallets } from "@wallet-standard/app";
import { isFrom, keyOf } from "./signature.ts";

type Ending = "declined" | "failed" | "switched" | "disconnected";
type Last = { wallet: string; how: Ending };
export type WalletState =
  | { step: "choose"; wallets: readonly string[]; last?: Last }
  | { step: "asking"; wallet: string }
  | { step: "connected"; wallet: string; address: string }
  | { step: "twins"; wallet: string };

type Wallet = ReturnType<Wallets["get"]>[number];
type Change = () => void;
type Input = { account: Wallet["accounts"][number]; message: Uint8Array };
type Usable = Wallet & {
  features: {
    "standard:connect": { connect(): Promise<Pick<Wallet, "accounts">> };
    "standard:events": { on(event: "change", listener: Change): () => void };
    "solana:signMessage": { signMessage: (input: Input) => Promise<unknown> };
  };
};

const names = ["Phantom", "Backpack", "Solflare"];

function attempt<T>(read: () => T) {
  try {
    return read();
  } catch {
    return undefined;
  }
}

const field = (obj: unknown, key: string): unknown =>
  typeof obj === "object" && obj !== null ? Reflect.get(obj, key) : undefined;

const refusal = (error: unknown) =>
  attempt(() => field(error, "code")) === 4001 ? "declined" : "failed";

const usable = (wallet: Wallet): wallet is Usable => {
  const { features } = wallet;
  return (
    typeof field(features["standard:connect"], "connect") === "function" &&
    typeof field(features["standard:events"], "on") === "function" &&
    typeof field(features["solana:signMessage"], "signMessage") === "function"
  );
};

const solana = ({ chains }: Pick<Wallet, "chains">) =>
  chains.some((chain) => chain.startsWith("solana:"));

function live(wallet: Wallet | undefined) {
  return attempt(() => {
    const account = wallet?.accounts.find(solana);
    if (account === undefined) return undefined;
    const { address } = account;
    return typeof address === "string" && keyOf(address) !== undefined
      ? { account, address }
      : undefined;
  });
}

export function watchWallets(changed: () => void) {
  const registry = getWallets();
  let entries = new Map<string, Usable | undefined>();
  let wallets: string[] = [];
  let current: WalletState = { step: "choose", wallets };
  const state = () => current;
  let off: (() => void) | undefined;

  function publish(next: WalletState, unsubscribe?: () => void) {
    current = next;
    const remove = off;
    off = unsubscribe;
    if (remove !== undefined) attempt(remove);
    changed();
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
    if (current.step !== "connected") return undefined;
    const connected = current;
    const held = live(entries.get(connected.wallet));
    if (current !== connected) return undefined;
    if (held?.address === connected.address) return held.account;
    finish(held === undefined ? "disconnected" : "switched");
    return undefined;
  }

  async function ask(name: string) {
    const wallet = entries.get(name);
    if (state().step !== "choose" || wallet === undefined) return;
    const request: WalletState = { step: "asking", wallet: name };
    publish(request);
    if (current !== request) return;
    try {
      const { accounts } = await wallet.features["standard:connect"].connect();
      if (current !== request) return;
      const addresses = accounts.map((account) => account.address);
      let connected: WalletState | undefined;
      const remove = wallet.features["standard:events"].on("change", () => {
        if (current === connected) check();
      });
      const address = live(wallet)?.address;
      const held = address !== undefined && addresses.includes(address);
      if (current === request && held && typeof remove === "function") {
        connected = { step: "connected", wallet: name, address };
        publish(connected, remove);
      } else {
        attempt(remove);
        if (current === request) finish("failed");
      }
    } catch (error) {
      if (current === request) finish(refusal(error));
    }
  }

  async function sign(message: Uint8Array<ArrayBuffer>) {
    const connected = current;
    let signature: Uint8Array<ArrayBuffer> | undefined;
    try {
      if (connected.step !== "connected") return "failed";
      const wallet = entries.get(connected.wallet);
      const account = check();
      if (wallet === undefined || account === undefined) return "failed";
      const result = await wallet.features["solana:signMessage"].signMessage({
        account,
        message: message.slice(),
      });
      const bytes = Array.isArray(result)
        ? field(result[0], "signature")
        : undefined;
      if (!(bytes instanceof Uint8Array)) return "failed";
      signature = new Uint8Array(bytes);
      bytes.fill(0);
      if (current === connected) {
        const valid = await isFrom(connected.address, message, signature);
        check();
        if (current === connected && valid) return signature;
      }
      signature.fill(0);
      return current === connected ? "not-yours" : "failed";
    } catch (error) {
      signature?.fill(0);
      return refusal(error);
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
    choose: (wallet: string) => void ask(wallet),
    cancel: () => finish(),
    check: () => void check(),
    sign,
  };
}
