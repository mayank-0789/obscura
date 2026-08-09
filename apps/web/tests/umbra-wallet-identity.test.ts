import { describe, it, expect, vi } from "vitest";
import { masterSeedSchemeCurrent } from "@umbra-privacy/sdk/master-seed-schemes";
import {
  PINNED_CONSENT_MESSAGE_SHA256,
  sha256Hex,
  verifyConsentMessage,
  walletEtaAddress,
  checkWalletForMigration,
} from "../lib/umbra-wallet-identity";
import { PINNED_MASTER_SEED_MESSAGE_SHA256 } from "../lib/umbra-master-seed-scheme";

// Stage 3 step 2: read-only browser identity. Nothing here moves funds. The failure this
// suite guards is a merchant migrating with a wallet whose signature is not reproducible —
// after custody transfer that is unrecoverable by anyone, including us.

const REAL_MESSAGE = masterSeedSchemeCurrent.messageToSign;
const WALLET = "3KaFrouG2vx7UbGVPCo2gas3ZHyD9iJ49W78W1CRo7Rj";

describe("consent message pin", () => {
  it("browser and server pins are the same value", () => {
    // Two constants in two files; if they ever drift the browser would sign a different
    // message than the server expects and derive a different identity.
    expect(PINNED_CONSENT_MESSAGE_SHA256).toBe(PINNED_MASTER_SEED_MESSAGE_SHA256);
  });

  it("matches the message the installed SDK actually ships", async () => {
    expect(await sha256Hex(REAL_MESSAGE)).toBe(PINNED_CONSENT_MESSAGE_SHA256);
    expect(await verifyConsentMessage(REAL_MESSAGE)).toBe(true);
  });

  it("rejects a tampered message — even one character", async () => {
    expect(await verifyConsentMessage(REAL_MESSAGE + " ")).toBe(false);
    expect(await verifyConsentMessage(REAL_MESSAGE.slice(0, -1))).toBe(false);
    expect(await verifyConsentMessage("")).toBe(false);
  });
});

describe("walletEtaAddress", () => {
  it("is the wallet's own public key — the account IS the signer", () => {
    expect(walletEtaAddress(WALLET)).toBe(WALLET);
  });
});

describe("checkWalletForMigration", () => {
  const deterministic = (sig: number[]) =>
    vi.fn(async () => Uint8Array.from(sig));

  it("passes for a well-behaved wallet and returns the ETA address", async () => {
    const signMessage = deterministic([1, 2, 3, 4]);
    const r = await checkWalletForMigration({
      publicKeyBase58: WALLET,
      consentMessage: REAL_MESSAGE,
      signMessage,
    });
    expect(r).toEqual({ ok: true, etaAddress: WALLET });
    // Signed twice on purpose — that IS the check.
    expect(signMessage).toHaveBeenCalledTimes(2);
  });

  it("REFUSES a wallet that signs non-deterministically", async () => {
    // The catastrophic case: a different signature means a different master seed, so a
    // different set of viewing keys, so an unreadable balance — with no error anywhere.
    let n = 0;
    const signMessage = vi.fn(async () => Uint8Array.from([1, 2, 3, ++n]));
    const r = await checkWalletForMigration({
      publicKeyBase58: WALLET,
      consentMessage: REAL_MESSAGE,
      signMessage,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("nondeterministic_wallet");
      expect(r.detail).toContain("unreachable");
    }
  });

  it("refuses when the consent message does not match the pin", async () => {
    const signMessage = deterministic([1, 2, 3]);
    const r = await checkWalletForMigration({
      publicKeyBase58: WALLET,
      consentMessage: "Umbra Protocol - some other version",
      signMessage,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("consent_message_mismatch");
    // Must not have asked the user to sign anything it could not verify first.
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("refuses with no wallet connected, without signing", async () => {
    const signMessage = deterministic([1]);
    for (const pk of [null, undefined, ""]) {
      const r = await checkWalletForMigration({
        publicKeyBase58: pk,
        consentMessage: REAL_MESSAGE,
        signMessage,
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe("wallet_not_connected");
    }
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("surfaces a user rejecting the signature prompt as its own reason", async () => {
    const signMessage = vi.fn(async () => {
      throw new Error("User rejected the request.");
    });
    const r = await checkWalletForMigration({
      publicKeyBase58: WALLET,
      consentMessage: REAL_MESSAGE,
      signMessage,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("signing_rejected");
      expect(r.detail).toContain("rejected");
    }
  });

  it("treats an empty signature as non-deterministic, not as a match", async () => {
    // Two empty buffers compare equal but mean the wallet returned nothing.
    const signMessage = vi.fn(async () => new Uint8Array([]));
    const r = await checkWalletForMigration({
      publicKeyBase58: WALLET,
      consentMessage: REAL_MESSAGE,
      signMessage,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("nondeterministic_wallet");
  });
});

describe("bundle discipline", () => {
  it("the browser module does not import the 21MB Umbra SDK", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(
      new URL("../lib/umbra-wallet-identity.ts", import.meta.url),
      "utf8",
    );
    // The whole point of step 2 costing ~1.7KB instead of megabytes.
    expect(src).not.toMatch(/from\s+["']@umbra-privacy\//);
  });
});
