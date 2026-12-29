import type { Page } from "playwright-core";

type Kind = Readonly<{
  name: string;
  chains?: readonly string[];
  accounts?: readonly string[];
  announced?: "twice" | "later";
  broken?: true;
  without?: string;
  other?: string;
  second?: string;
  connects?: "by throwing" | "without a promise";
}>;
type Account = Readonly<{
  address: string;
  publicKey: Uint8Array;
  chains: readonly string[];
  features: readonly string[];
}>;
type Fake = Readonly<{
  announce: () => void;
  leave: () => void;
  answer: (address: string | null, own?: string | null) => void;
  listening: () => number;
  refuse: (error: unknown) => void;
  switchTo: (address: string | null, quietly?: boolean) => void;
  mention: () => void;
}>;

type Api = Readonly<{ register: (wallet: object) => () => void }>;

declare global {
  interface Window {
    fakes: Fake[];
    calls: string[];
    looked: boolean;
  }
  interface WindowEventMap {
    "wallet-standard:app-ready": CustomEvent<Api>;
  }
}

export async function withWallets(
  page: Page,
  kinds: readonly Kind[],
): Promise<void> {
  await page.addInitScript((all: readonly Kind[]) => {
    window.calls = [];
    window.looked = false;
    addEventListener("wallet-standard:app-ready", () => {
      window.looked = true;
    });
    window.fakes = all.map((kind) => {
      const chains = kind.chains ?? [
        "solana:mainnet",
        "solana:devnet",
        "solana:testnet",
      ];
      const account = (address: string): Account => ({
        address,
        publicKey: new Uint8Array(32),
        chains,
        features: ["solana:signMessage", "solana:signTransaction"],
      });
      let accounts = (kind.accounts ?? []).map(account);
      let open: {
        yes: (answer: { accounts: readonly Account[] }) => void;
        no: (error: unknown) => void;
      }[] = [];
      const listeners = new Set<(change: object) => void>();
      const call = (what: string, input?: unknown) => {
        window.calls.push(
          input === undefined
            ? `${kind.name} ${what}`
            : `${kind.name} ${what} ${JSON.stringify(input)}`,
        );
      };
      const never = (what: string) => ({
        version: "1.0.0",
        [what]: async (input: unknown) => {
          call(what, input);
          throw new Error("never asked for");
        },
      });
      const features: Record<string, unknown> = {
        "standard:connect": {
          version: "1.0.0",
          connect: (input: unknown) => {
            call("connect", input);
            if (kind.connects === "without a promise") return { accounts };
            if (kind.connects === "by throwing")
              throw Object.assign(new Error("no"), { code: 4001 });
            return new Promise((yes, no) => {
              open.push({ yes, no });
            });
          },
        },
        "standard:disconnect": never("disconnect"),
        "standard:events": {
          version: "1.0.0",
          on: (_: string, listener: (change: object) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
        "solana:signIn": never("signIn"),
        "solana:signMessage": never("signMessage"),
        "solana:signTransaction": never("signTransaction"),
        "solana:signAndSendTransaction": never("signAndSendTransaction"),
      };
      if (kind.without !== undefined) delete features[kind.without];
      const tell = (change: object) => {
        for (const listener of listeners) listener(change);
      };
      const wallet = {
        version: "1.0.0",
        name: kind.name,
        icon: "data:image/png;base64,",
        get chains() {
          if (kind.broken === true) throw new Error("broken wallet");
          return chains;
        },
        features,
        get accounts() {
          if (accounts.length === 0) return accounts;
          if (kind.second !== undefined)
            return [...accounts, account(kind.second)];
          if (kind.other === undefined) return accounts;
          const elsewhere = { ...account(kind.other), chains: ["sui:mainnet"] };
          return [elsewhere, ...accounts];
        },
      };
      const leaves: (() => void)[] = [];
      const hand = (api: Api) => {
        leaves.push(api.register(wallet));
      };
      const announce = () => {
        dispatchEvent(
          new CustomEvent("wallet-standard:register-wallet", { detail: hand }),
        );
      };
      if (kind.announced !== "later") {
        announce();
        addEventListener("wallet-standard:app-ready", ({ detail: api }) => {
          hand(api);
          if (kind.announced === "twice") hand(api);
        });
      }
      return {
        announce,
        leave: () => {
          for (const leave of leaves) leave();
        },
        answer: (address, own = address) => {
          accounts = own === null ? [] : [account(own)];
          const told = address === null ? [] : [account(address)];
          if (kind.second !== undefined) told.unshift(account(kind.second));
          const answer = { accounts: told };
          for (const { yes } of open) yes(answer);
          open = [];
        },
        refuse: (error) => {
          for (const { no } of open) no(error);
          open = [];
        },
        switchTo: (address, quietly = false) => {
          accounts = address === null ? [] : [account(address)];
          if (!quietly) tell({ accounts });
        },
        listening: () => listeners.size,
        mention: () => {
          tell({ features });
        },
      } satisfies Fake;
    });
  }, kinds);
}
