import type { Page } from "playwright-core";

type Kind = Readonly<{
  name: string;
  chains?: readonly string[];
  accounts?: readonly string[];
  announced?: "at once" | "twice" | "later";
  broken?: true;
  without?: string;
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
  refuse: (error: unknown) => void;
  switchTo: (address: string | null, quietly?: boolean) => void;
  mention: () => void;
}>;

type Api = Readonly<{ register: (wallet: object) => () => void }>;

declare global {
  interface Window {
    fakes: Fake[];
    calls: string[];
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
          connect: async (input: unknown) => {
            call("connect", input);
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
          return accounts;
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
          const answer = {
            accounts: address === null ? [] : [account(address)],
          };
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
        mention: () => {
          tell({ features });
        },
      } satisfies Fake;
    });
  }, kinds);
}
