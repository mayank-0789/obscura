import { describe, it, expect } from "vitest";
import type { Connection } from "@solana/web3.js";
import nacl from "tweetnacl";
import { verifyEnvelope, InMemoryReplayStore } from "../src/express.js";
import { buildAttestationMessage } from "../src/attestation.js";

// End-to-end verifyEnvelope coverage: a real Obscura-signed envelope is accepted,
// and every rejection branch (field mismatch, bad/missing attestation, replay,
// missing on-chain tx) returns ok:false with a reason — using a mock Connection.
const GOLDEN_SECRET_B64 =
  "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwfqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLA==";
const GOLDEN_PUBKEY = "GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB";
const MERCHANT_ETA = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const ASSET = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const AMOUNT = "10000";
const RESOURCE = "https://merchant.example.com/article/1";
const QUEUE_SIG = "5h2kQ1exampleQueueSignature1111111111111111111111111111111";

function sign(fields: Parameters<typeof buildAttestationMessage>[0]): string {
  const msg = Buffer.from(buildAttestationMessage(fields), "utf8");
  const sk = Buffer.from(GOLDEN_SECRET_B64, "base64");
  return Buffer.from(
    nacl.sign.detached(new Uint8Array(msg), new Uint8Array(sk)),
  ).toString("base64");
}

// Build a base64 PAYMENT-SIGNATURE header for an envelope, signing a valid
// attestation over its fields (override fields to forge specific failures).
function makeHeader(over: Record<string, unknown> = {}): string {
  const attestedAt = String(Date.now());
  const env = {
    scheme: "umbra-mixer-v1",
    network: "solana-devnet",
    asset: ASSET,
    amount: AMOUNT,
    recipientEtaAddress: MERCHANT_ETA,
    resource: RESOURCE,
    queueSignature: QUEUE_SIG,
    callbackSignature: "",
    attestedAt,
    ...over,
  } as Record<string, unknown>;
  // Sign over the (possibly overridden) envelope fields unless an attestation
  // was explicitly provided in `over`.
  if (!("attestation" in over)) {
    env.attestation = sign({
      network: env.network as string,
      asset: env.asset as string,
      amount: env.amount as string,
      recipient: env.recipientEtaAddress as string,
      resource: env.resource as string,
      queueSignature: env.queueSignature as string,
      callbackSignature: (env.callbackSignature as string) ?? "",
      attestedAt: env.attestedAt as string,
    });
  }
  return Buffer.from(JSON.stringify(env), "utf8").toString("base64");
}

const okConnection = {
  getTransaction: async () => ({ meta: { err: null } }),
} as unknown as Connection;

function ctx(over: Partial<Parameters<typeof verifyEnvelope>[0]> = {}) {
  return {
    paymentHeader: makeHeader(),
    merchantEta: MERCHANT_ETA,
    expectedAsset: ASSET,
    expectedAmount: AMOUNT,
    expectedNetwork: "solana-devnet" as const,
    resourceUrl: RESOURCE,
    replayStore: new InMemoryReplayStore(),
    replayWindowMs: 5 * 60 * 1000,
    connection: okConnection,
    obscuraAttestationPublicKey: GOLDEN_PUBKEY,
    attestationMaxAgeMs: 10 * 60 * 1000,
    ...over,
  };
}

describe("verifyEnvelope", () => {
  it("accepts a valid signed envelope", async () => {
    const r = await verifyEnvelope(ctx());
    expect(r.ok).toBe(true);
  });

  it("rejects an amount that doesn't match the route", async () => {
    const r = await verifyEnvelope(ctx({ paymentHeader: makeHeader({ amount: "20000" }) }));
    expect(r).toMatchObject({ ok: false });
  });

  it("rejects a recipient that isn't the merchant", async () => {
    const r = await verifyEnvelope(ctx({ paymentHeader: makeHeader({ recipientEtaAddress: GOLDEN_PUBKEY }) }));
    expect(r).toMatchObject({ ok: false });
  });

  it("rejects a missing attestation", async () => {
    const r = await verifyEnvelope(ctx({ paymentHeader: makeHeader({ attestation: undefined }) }));
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("attestation") });
  });

  it("rejects a forged attestation (signed by the wrong key)", async () => {
    // valid envelope shape but attestation is garbage
    const r = await verifyEnvelope(ctx({ paymentHeader: makeHeader({ attestation: "AAAA" }) }));
    expect(r).toMatchObject({ ok: false });
  });

  it("rejects a callbackSignature not covered by the attestation", async () => {
    // attestation signed with callbackSignature "" but the envelope carries a
    // foreign one — the v2 binding must reject the swap.
    const attestedAt = String(Date.now());
    const attestation = sign({
      network: "solana-devnet",
      asset: ASSET,
      amount: AMOUNT,
      recipient: MERCHANT_ETA,
      resource: RESOURCE,
      queueSignature: QUEUE_SIG,
      callbackSignature: "",
      attestedAt,
    });
    const header = makeHeader({
      callbackSignature: "FOREIGNcallbackSig",
      attestation,
      attestedAt,
    });
    const r = await verifyEnvelope(ctx({ paymentHeader: header }));
    expect(r).toMatchObject({ ok: false });
  });

  it("rejects a replayed queueSignature", async () => {
    const store = new InMemoryReplayStore();
    store.reserve(QUEUE_SIG, 10 * 60 * 1000);
    const r = await verifyEnvelope(ctx({ replayStore: store }));
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("replay") });
  });

  it("treats a not-yet-visible queue tx as RETRYABLE, not a bad payment", async () => {
    // The agent already settled before presenting this envelope, so "not found"
    // is RPC lag. A terminal 400 here would reject a payment that was made.
    const notFound = { getTransaction: async () => null } as unknown as Connection;
    const r = await verifyEnvelope(ctx({ connection: notFound }));
    expect(r).toMatchObject({ ok: false, retryable: true });
  });

  it("rejects an oversized payment header before decoding (DoS guard)", async () => {
    const huge = "A".repeat(9 * 1024);
    const r = await verifyEnvelope(ctx({ paymentHeader: huge }));
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("too large") });
  });

  it("marks a transient RPC error as retryable (so the merchant answers 503, not 400)", async () => {
    const flaky = {
      getTransaction: async () => {
        throw new Error("rpc timeout");
      },
    } as unknown as Connection;
    const r = await verifyEnvelope(ctx({ connection: flaky }));
    expect(r).toMatchObject({ ok: false, retryable: true });
  });

  it("reserves with a TTL covering the attestation window, not just the replay window", async () => {
    let capturedTtl = 0;
    const store = {
      reserve: (_sig: string, ttl: number) => {
        capturedTtl = ttl;
        return true;
      },
      release: () => {},
    };
    await verifyEnvelope(
      ctx({ replayStore: store, replayWindowMs: 5 * 60 * 1000, attestationMaxAgeMs: 10 * 60 * 1000 }),
    );
    expect(capturedTtl).toBe(10 * 60 * 1000);
  });

  it("releases the reservation when verification fails (a legit retry can still succeed)", async () => {
    const store = new InMemoryReplayStore();
    const notFound = { getTransaction: async () => null } as unknown as Connection;
    await verifyEnvelope(ctx({ replayStore: store, connection: notFound }));
    // released → the sig can be reserved again (so a real retry isn't wedged)
    expect(store.reserve(QUEUE_SIG, 10 * 60 * 1000)).toBe(true);
  });
});
