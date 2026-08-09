import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, type TestDb } from "../helpers/test-db";
import { schema } from "@obscura-app/db";

// C-1 regression suite.
//
// The invariant under test: once the mixer has (or may have) moved money, NOTHING
// may revert the cap, mark the row `failed`, or release the idempotency key. A
// `failed` row drops out of `transactions_agent_idem_key_idx`, so rolling back
// after a settled transfer lets the very next retry issue a SECOND real transfer.
//
// Only the SDK's own `pruned` verdict — "the MPC dropped it, the credit did not
// land" — may roll back after a mixer call.

const MERCHANT_ETA = "So11111111111111111111111111111111111111112";
const MINT = "4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7";
const AMOUNT = "5000";

const h = vi.hoisted(() => ({
  db: null as unknown,
  agent: null as unknown,
  budget: null as unknown,
  // umbra
  mixer: vi.fn(),
  // attestation — the Phase-2 failure injection point
  signAttestation: vi.fn(),
  // redis lock spies
  released: [] as string[],
}));

vi.mock("@/lib/env", () => ({
  env: {
    STABLECOIN_MINT: MINT,
    NEXT_PUBLIC_SOLANA_CLUSTER: "devnet",
    OBSCURA_ATTESTATION_SECRET: Buffer.alloc(64).toString("base64"),
  },
}));

vi.mock("@/lib/db", async () => {
  const real = await vi.importActual<typeof import("@obscura-app/db")>(
    "@obscura-app/db",
  );
  return { ...real, get db() { return h.db; } };
});

vi.mock("@/lib/agent-auth", () => ({
  agentAuthGuard: vi.fn(async () => ({ agent: h.agent, budget: h.budget })),
}));

vi.mock("@/lib/umbra", () => ({
  createReceiverClaimableUtxo: (...args: unknown[]) => h.mixer(...args),
  getEncryptedBalance: vi.fn(async () => 1_000_000n),
  fundSubjectAddressIfNeeded: vi.fn(async () => {}),
}));

vi.mock("@/lib/attestation", () => ({
  signAttestation: (...args: unknown[]) => h.signAttestation(...args),
}));

vi.mock("@/lib/ratelimit", () => ({
  getInFlightStore: () => ({
    reserveFingerprint: async () => true,
    releaseFingerprint: async () => {},
    incrAgent: async () => 1,
    decrAgent: async () => {},
  }),
  tryAcquireLock: vi.fn(async () => "token"),
  releaseLock: vi.fn(async (key: string) => {
    h.released.push(key);
  }),
}));

function challenge(): string {
  return Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepts: [
        {
          scheme: "exact",
          network: "solana-devnet",
          asset: MINT,
          amount: AMOUNT,
          payTo: MERCHANT_ETA,
          resource: "https://merchant.test/headlines",
          maxTimeoutSeconds: 300,
          mimeType: "application/json",
        },
      ],
    }),
  ).toString("base64");
}

function request(idempotencyKey: string): Request {
  return new Request("https://obscura.test/api/x402/sign", {
    method: "POST",
    headers: { authorization: "Bearer pk_test", "content-type": "application/json" },
    body: JSON.stringify({
      paymentRequiredHeader: challenge(),
      resourceUrl: "https://merchant.test/headlines",
      idempotencyKey,
    }),
  });
}

let tdb: TestDb;

async function seed() {
  const [user] = await tdb.db
    .insert(schema.users)
    .values({ authId: "wallet-1" })
    .returning();
  const [agent] = await tdb.db
    .insert(schema.agents)
    .values({
      userId: user!.id,
      name: "a",
      etaAddress: "AgentEta1111111111111111111111111111111111",
      umbraStatus: "active",
    })
    .returning();
  const [budget] = await tdb.db
    .insert(schema.budgets)
    .values({ agentId: agent!.id, capUsdg: 1_000_000n })
    .returning();
  await tdb.db.insert(schema.merchants).values({
    ownerUserId: user!.id,
    etaAddress: MERCHANT_ETA,
    umbraStatus: "active",
  });
  h.agent = agent;
  h.budget = budget;
}

const spent = async () => {
  const [b] = await tdb.db
    .select()
    .from(schema.budgets)
    .where(eq(schema.budgets.agentId, (h.agent as { id: string }).id));
  return b!.spentUsdg;
};

const txRows = async () =>
  tdb.db
    .select()
    .from(schema.transactions)
    .where(eq(schema.transactions.agentId, (h.agent as { id: string }).id));

beforeEach(async () => {
  tdb = await makeTestDb();
  h.db = tdb.db;
  h.released = [];
  h.mixer.mockReset();
  h.signAttestation.mockReset().mockReturnValue("sig-b64");
  await seed();
});

afterEach(async () => {
  await tdb.close();
  vi.clearAllMocks();
});

describe("x402/sign — settlement boundary (C-1)", () => {
  it("holds the cap and the idempotency key when the receipt fails AFTER a finalized transfer", async () => {
    h.mixer.mockResolvedValue({
      queueSignature: "queue-sig",
      callbackSignature: "cb-sig",
      callbackStatus: "finalized",
      createProofAccountSignature: "proof-sig",
    });
    // Money has moved; now fail on the way to issuing the receipt.
    h.signAttestation.mockImplementation(() => {
      throw new Error("attestation key unreadable");
    });

    const { POST } = await import("@/app/api/x402/sign/route");
    const res = await POST(request("idem-1"));

    expect(res.status).toBe(500);
    // The charge must stand — this is the whole invariant.
    expect(await spent()).toBe(5_000n);
    // And the idempotency key must NOT be freed, or a retry double-spends.
    expect(h.released).not.toContain("idem:" + (h.agent as { id: string }).id + ":idem-1");

    const rows = await txRows();
    expect(rows).toHaveLength(1);
    // Never `failed` — that would drop it out of the partial unique index.
    expect(rows[0]!.status).not.toBe("failed");
    expect(rows[0]!.queueSignature).toBe("queue-sig");
  });

  it("does not roll back when the mixer throws AFTER submitting the queue tx", async () => {
    h.mixer.mockImplementation(async (input: { onQueueSubmitted?: (s: string) => void }) => {
      input.onQueueSubmitted?.("queue-sig-submitted");
      throw new Error("MPC monitor lost connection");
    });

    const { POST } = await import("@/app/api/x402/sign/route");
    const res = await POST(request("idem-2"));

    expect(res.status).toBe(500);
    expect(await spent()).toBe(5_000n); // cap held — the debit may have landed
    expect(h.released).toHaveLength(0); // idempotency key held

    const rows = await txRows();
    expect(rows[0]!.status).toBe("pending");
    expect(rows[0]!.queueSignature).toBe("queue-sig-submitted");
  });

  it("DOES roll back when the mixer throws before anything was submitted", async () => {
    h.mixer.mockRejectedValue(new Error("groth16 prove failed"));

    const { POST } = await import("@/app/api/x402/sign/route");
    const res = await POST(request("idem-3"));

    expect(res.status).toBe(500);
    expect(await spent()).toBe(0n); // nothing moved → refund the cap
    expect(h.released).toHaveLength(1); // and free the key so a retry works

    const rows = await txRows();
    expect(rows[0]!.status).toBe("failed");
  });

  it("DOES roll back on the SDK's own `pruned` verdict", async () => {
    h.mixer.mockResolvedValue({
      queueSignature: "queue-sig",
      callbackSignature: null,
      callbackStatus: "pruned",
      createProofAccountSignature: "proof-sig",
    });

    const { POST } = await import("@/app/api/x402/sign/route");
    const res = await POST(request("idem-4"));

    expect(res.status).toBe(500);
    expect(await spent()).toBe(0n);
    expect(h.released).toHaveLength(1);

    const rows = await txRows();
    expect(rows[0]!.status).toBe("failed");
  });

  it("still issues a receipt when the callback is merely in flight", async () => {
    h.mixer.mockResolvedValue({
      queueSignature: "queue-sig",
      callbackSignature: null,
      callbackStatus: "timed-out",
      createProofAccountSignature: "proof-sig",
    });

    const { POST } = await import("@/app/api/x402/sign/route");
    const res = await POST(request("idem-5"));

    expect(res.status).toBe(200);
    expect(await spent()).toBe(5_000n); // cap held; reconcile settles it
    const rows = await txRows();
    expect(rows[0]!.status).toBe("pending");
  });
});
