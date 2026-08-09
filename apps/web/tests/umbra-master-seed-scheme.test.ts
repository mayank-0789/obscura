import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFile } from "node:fs/promises";
import {
  masterSeedSchemeCurrent,
  masterSeedSchemeV1,
  masterSeedSchemeV2,
  masterSeedSchemeV4,
} from "@umbra-privacy/sdk/master-seed-schemes";
import {
  PINNED_MASTER_SEED_MESSAGE_SHA256,
  PINNED_MASTER_SEED_MESSAGE_LENGTH,
  PINNED_UMBRA_SDK_VERSION,
  MasterSeedSchemeDriftError,
  masterSeedMessageDigest,
  currentMasterSeedMessageDigest,
  assertMasterSeedSchemeUnchanged,
  resetMasterSeedSchemeCheckForTests,
} from "../lib/umbra-master-seed-scheme";

// The Umbra master seed derives from a signature over a fixed consent message, and that
// message has changed across SDK releases. A change leaves every ETA address identical
// (the address is just the signer's public key) but moves every viewing key — so balances
// read as EMPTY rather than erroring. This suite makes an SDK bump fail here, loudly,
// instead of in production, silently.

describe("pinned master-seed consent message", () => {
  beforeEach(() => resetMasterSeedSchemeCheckForTests());

  it("matches the installed SDK — if this fails, the SDK bump can orphan every balance", () => {
    expect(currentMasterSeedMessageDigest()).toBe(PINNED_MASTER_SEED_MESSAGE_SHA256);
    expect(masterSeedSchemeCurrent.messageToSign.length).toBe(
      PINNED_MASTER_SEED_MESSAGE_LENGTH,
    );
  });

  it("records the exact SDK version the pin was taken from", async () => {
    // package.json must pin exactly (no caret), or a lockfile refresh could move the
    // message without anyone bumping a version string.
    const pkg = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as { dependencies: Record<string, string> };

    expect(pkg.dependencies["@umbra-privacy/sdk"]).toBe(PINNED_UMBRA_SDK_VERSION);
    expect(PINNED_UMBRA_SDK_VERSION).not.toMatch(/^[\^~]/);
  });

  it("passes for the installed SDK and memoises", () => {
    expect(() => assertMasterSeedSchemeUnchanged()).not.toThrow();
    expect(() => assertMasterSeedSchemeUnchanged()).not.toThrow();
  });
});

describe("the drift it is designed to catch is real, not hypothetical", () => {
  it("every historical scheme would derive a different seed", () => {
    // Four distinct messages shipped by this very SDK. Any of them silently substituted
    // for the current one produces different viewing keys.
    const digests = [
      masterSeedSchemeV1,
      masterSeedSchemeV2,
      masterSeedSchemeV4,
      masterSeedSchemeCurrent,
    ].map((s) => masterSeedMessageDigest(s.messageToSign));

    expect(new Set(digests).size).toBe(4);
    for (const d of digests.slice(0, 3)) {
      expect(d).not.toBe(PINNED_MASTER_SEED_MESSAGE_SHA256);
    }
  });

  it("v2 and v4 differ despite identical length — length alone is not a safe check", () => {
    expect(masterSeedSchemeV2.messageToSign.length).toBe(
      masterSeedSchemeV4.messageToSign.length,
    );
    expect(masterSeedSchemeV2.messageToSign).not.toBe(masterSeedSchemeV4.messageToSign);
    expect(masterSeedMessageDigest(masterSeedSchemeV2.messageToSign)).not.toBe(
      masterSeedMessageDigest(masterSeedSchemeV4.messageToSign),
    );
  });

  it("the current scheme id is not a stable version, so the pin must be on content", () => {
    // If `id` were "v5" we could pin by id via withMasterSeedScheme(). It is "current",
    // which is exactly why the digest pin exists.
    expect(masterSeedSchemeCurrent.id).toBe("current");
  });
});

describe("digest helper", () => {
  it("is stable and sensitive to a single character", () => {
    const a = masterSeedMessageDigest("Umbra Protocol");
    expect(masterSeedMessageDigest("Umbra Protocol")).toBe(a);
    expect(masterSeedMessageDigest("Umbra protocol")).not.toBe(a);
  });

  it("distinguishes a trailing newline — the v4 message differs by leading whitespace", () => {
    expect(masterSeedMessageDigest("x")).not.toBe(masterSeedMessageDigest("x\n"));
  });
});

describe("MasterSeedSchemeDriftError", () => {
  it("names both digests and says why it matters", () => {
    const err = new MasterSeedSchemeDriftError("aaa", "bbb", 99);
    expect(err.name).toBe("MasterSeedSchemeDriftError");
    expect(err.expected).toBe("aaa");
    expect(err.actual).toBe("bbb");
    expect(err.message).toContain("aaa");
    expect(err.message).toContain("bbb");
    // The operator reading this at 3am needs the consequence, not just the mismatch.
    expect(err.message).toContain("EMPTY");
    expect(err.message).toContain("withMasterSeedScheme");
  });
});

describe("drift detection (simulated SDK upgrade)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock("@umbra-privacy/sdk/master-seed-schemes");
  });

  it("THROWS when the installed SDK ships a different consent message", async () => {
    // Exactly what an @umbra-privacy/sdk bump would look like if the message moved again.
    vi.doMock("@umbra-privacy/sdk/master-seed-schemes", () => ({
      masterSeedSchemeCurrent: {
        id: "current",
        description: "hypothetical next release",
        messageToSign: "Umbra Protocol - a revised consent message",
      },
    }));

    const mod = await import("../lib/umbra-master-seed-scheme");
    mod.resetMasterSeedSchemeCheckForTests();

    expect(() => mod.assertMasterSeedSchemeUnchanged()).toThrow(
      /consent message changed/i,
    );
    try {
      mod.assertMasterSeedSchemeUnchanged();
    } catch (e) {
      expect((e as Error).name).toBe("MasterSeedSchemeDriftError");
      expect((e as Error).message).toContain(PINNED_MASTER_SEED_MESSAGE_SHA256);
    }
  });

  it("throws again on every call — a drifted client must never be constructed", async () => {
    vi.doMock("@umbra-privacy/sdk/master-seed-schemes", () => ({
      masterSeedSchemeCurrent: { id: "current", description: "x", messageToSign: "drifted" },
    }));
    const mod = await import("../lib/umbra-master-seed-scheme");
    mod.resetMasterSeedSchemeCheckForTests();

    // Memoisation must cache only SUCCESS, never a failure.
    expect(() => mod.assertMasterSeedSchemeUnchanged()).toThrow();
    expect(() => mod.assertMasterSeedSchemeUnchanged()).toThrow();
  });
});

describe("getPinnedConsentMessage (server → browser handoff)", () => {
  // The drift-detection suite above leaves a vi.doMock in place; without clearing it a
  // fresh import here would pick up the mocked (drifted) SDK.
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock("@umbra-privacy/sdk/master-seed-schemes");
    resetMasterSeedSchemeCheckForTests();
  });

  it("returns the real message plus the digest the browser will re-verify", async () => {
    const { getPinnedConsentMessage } = await import("../lib/umbra-master-seed-scheme");
    const { message, sha256 } = getPinnedConsentMessage();
    expect(message).toBe(masterSeedSchemeCurrent.messageToSign);
    expect(sha256).toBe(PINNED_MASTER_SEED_MESSAGE_SHA256);
    expect(masterSeedMessageDigest(message)).toBe(sha256);
  });

  it("asserts the pin BEFORE handing anything to a wallet", async () => {
    // A drifted message must never reach a merchant's signer — signing the wrong one
    // derives an identity the server cannot agree with, unrecoverable after Stage 3.
    vi.resetModules();
    vi.doMock("@umbra-privacy/sdk/master-seed-schemes", () => ({
      masterSeedSchemeCurrent: { id: "current", description: "x", messageToSign: "drifted" },
    }));
    const mod = await import("../lib/umbra-master-seed-scheme");
    mod.resetMasterSeedSchemeCheckForTests();
    expect(() => mod.getPinnedConsentMessage()).toThrow(/consent message changed/i);
    vi.doUnmock("@umbra-privacy/sdk/master-seed-schemes");
  });
});
