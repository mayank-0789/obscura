import { describe, it, expect, beforeEach } from "vitest";
import {
  acquireInFlight,
  releaseInFlight,
  InMemoryInFlightStore,
} from "../lib/inflight";

// The in-flight guard collapses duplicate spend intent (idempotency on retry) and
// bounds per-agent concurrency. Orchestration is store-agnostic so it works the
// same backed by Redis (multi-instance) or an in-memory map (dev/single process).
const TTL = 60_000;
const opts = (fingerprint: string, agentId = "a") => ({
  fingerprint,
  agentId,
  limit: 3,
  ttlMs: TTL,
});

describe("acquire/releaseInFlight", () => {
  let store: InMemoryInFlightStore;
  beforeEach(() => {
    store = new InMemoryInFlightStore();
  });

  it("admits a fresh spend", async () => {
    expect((await acquireInFlight(store, opts("fp1"))).ok).toBe(true);
  });

  it("rejects a duplicate in-flight fingerprint as conflict", async () => {
    await acquireInFlight(store, opts("fp1"));
    expect(await acquireInFlight(store, opts("fp1"))).toMatchObject({
      ok: false,
      code: "conflict",
    });
  });

  it("enforces the per-agent concurrency limit", async () => {
    for (let i = 0; i < 3; i++) {
      expect((await acquireInFlight(store, opts(`fp${i}`))).ok).toBe(true);
    }
    expect(await acquireInFlight(store, opts("fp3"))).toMatchObject({
      ok: false,
      code: "rate_limited",
    });
  });

  it("does not consume a slot when rejected over-limit", async () => {
    for (let i = 0; i < 3; i++) await acquireInFlight(store, opts(`fp${i}`));
    await acquireInFlight(store, opts("fp3")); // rejected over-limit
    await releaseInFlight(store, { fingerprint: "fp0", agentId: "a" });
    // one slot freed → a new fingerprint is admitted (proves the rejected one
    // didn't permanently consume a slot)
    expect((await acquireInFlight(store, opts("fp4"))).ok).toBe(true);
  });

  it("frees the fingerprint on release (allows re-acquire)", async () => {
    await acquireInFlight(store, opts("fp1"));
    await releaseInFlight(store, { fingerprint: "fp1", agentId: "a" });
    expect((await acquireInFlight(store, opts("fp1"))).ok).toBe(true);
  });

  it("isolates concurrency counts per agent", async () => {
    for (let i = 0; i < 3; i++) await acquireInFlight(store, opts(`a${i}`, "agentA"));
    // agentB is unaffected by agentA being at its limit
    expect((await acquireInFlight(store, opts("b0", "agentB"))).ok).toBe(true);
  });
});
