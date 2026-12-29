import { generateKeyPairSync } from "node:crypto";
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
  signs?: "by throwing" | "without a promise";
  keys?: Readonly<Record<string, readonly number[]>>;
}>;
type Answer =
  | "yes"
  | "another account"
  | "a changed message"
  | "one bit changed"
  | "a byte too few"
  | "a byte too many"
  | "no signature"
  | "text for a signature"
  | "nothing";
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
  sign: (answer: Answer) => Promise<void>;
  refuseToSign: (error: unknown) => void;
  takeOver: () => void;
}>;

type Api = Readonly<{ register: (wallet: object) => () => void }>;

declare global {
  interface Window {
    fakes: Fake[];
    calls: string[];
    looked: boolean;
    signed: { address: string; message: string }[];
    returned: Uint8Array[];
  }
  interface WindowEventMap {
    "wallet-standard:app-ready": CustomEvent<Api>;
  }
}

const letters = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(bytes: Uint8Array): string {
  let number = BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
  let text = "";
  for (; number > 0n; number /= 58n)
    text = (letters[Number(number % 58n)] ?? "") + text;
  const zeros = bytes.findIndex((byte) => byte > 0);
  return "1".repeat(zeros < 0 ? bytes.length : zeros) + text;
}

export function person(): { address: string; key: number[] } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    address: base58(
      publicKey.export({ format: "der", type: "spki" }).subarray(-32),
    ),
    key: [...privateKey.export({ format: "der", type: "pkcs8" })],
  };
}

export async function withWallets(
  page: Page,
  kinds: readonly Kind[],
): Promise<void> {
  await page.addInitScript((all: readonly Kind[]) => {
    window.calls = [];
    window.signed = [];
    window.returned = [];
    window.looked = false;
    addEventListener("wallet-standard:app-ready", () => {
      window.looked = true;
    });
    const signers: Record<string, unknown>[] = [];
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
      let toSign: {
        input: { account: Account; message: Uint8Array<ArrayBuffer> };
        yes: (answer: unknown) => void;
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
        "solana:signMessage": {
          version: "1.1.0",
          signMessage: (input: (typeof toSign)[number]["input"]) => {
            call("signMessage");
            window.signed.push({
              address: input.account.address,
              message: new TextDecoder().decode(input.message),
            });
            if (kind.signs === "without a promise") return [];
            if (kind.signs === "by throwing")
              throw Object.assign(new Error("no"), { code: 4001 });
            return new Promise((yes, no) => {
              toSign.push({ input, yes, no });
            });
          },
        },
        "solana:signTransaction": never("signTransaction"),
        "solana:signAndSendTransaction": never("signAndSendTransaction"),
      };
      signers.push(features);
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
        takeOver: () => {
          for (const signer of signers)
            signer["solana:signMessage"] = features["solana:signMessage"];
        },
        refuseToSign: (error) => {
          for (const { no } of toSign) no(error);
          toSign = [];
        },
        sign: async (answer) => {
          for (const { input, yes } of toSign.splice(0)) {
            const { address } = input.account;
            const message =
              answer === "a changed message"
                ? new Uint8Array([...input.message, 33])
                : input.message;
            const [, secret] =
              Object.entries(kind.keys ?? {}).find(
                ([one]) => (one === address) === (answer !== "another account"),
              ) ?? [];
            const key = await crypto.subtle.importKey(
              "pkcs8",
              new Uint8Array(secret ?? []),
              "Ed25519",
              false,
              ["sign"],
            );
            let signature = new Uint8Array(
              await crypto.subtle.sign("Ed25519", key, message),
            );
            if (answer === "one bit changed")
              signature[40] = (signature[40] ?? 0) ^ 1;
            if (answer === "a byte too few") signature = signature.slice(1);
            if (answer === "a byte too many")
              signature = new Uint8Array([...signature, 0]);
            const odd = {
              "no signature": [{ signedMessage: message }],
              "text for a signature": [{ signature: "a".repeat(64) }],
              nothing: undefined,
            };
            if (!(answer in odd)) window.returned.push(signature);
            yes(
              answer in odd
                ? Reflect.get(odd, answer)
                : [{ signedMessage: message, signature }],
            );
          }
        },
        mention: () => {
          tell({ features });
        },
      } satisfies Fake;
    });
  }, kinds);
}
