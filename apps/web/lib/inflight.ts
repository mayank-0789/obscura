/**
 * Multi-instance-safe in-flight guard for the spend path. Orchestration is
 * store-agnostic: backed by Redis in production (so two app instances can't both
 * admit the same spend) and by an in-memory map in dev / when Redis is absent.
 * No "server-only" / env imports here so it stays unit-testable.
 */
export interface InFlightStore {
  /** Reserve a fingerprint. Returns false if it's already reserved. */
  reserveFingerprint(fp: string, ttlMs: number): Promise<boolean>;
  releaseFingerprint(fp: string): Promise<void>;
  /** Increment the agent's in-flight count; returns the NEW count. */
  incrAgent(agentId: string, ttlMs: number): Promise<number>;
  decrAgent(agentId: string): Promise<void>;
}

export type AcquireResult =
  | { ok: true }
  | { ok: false; code: "conflict" | "rate_limited"; message: string };

export async function acquireInFlight(
  store: InFlightStore,
  opts: { fingerprint: string; agentId: string; limit: number; ttlMs: number },
): Promise<AcquireResult> {
  const reserved = await store.reserveFingerprint(opts.fingerprint, opts.ttlMs);
  if (!reserved) {
    return {
      ok: false,
      code: "conflict",
      message: "duplicate spend request already in flight; do not retry",
    };
  }
  const count = await store.incrAgent(opts.agentId, opts.ttlMs);
  if (count > opts.limit) {
    // roll back both reservations so a rejection never consumes a slot
    await store.decrAgent(opts.agentId);
    await store.releaseFingerprint(opts.fingerprint);
    return {
      ok: false,
      code: "rate_limited",
      message: `agent has ${count - 1} spends in flight; max ${opts.limit}`,
    };
  }
  return { ok: true };
}

export async function releaseInFlight(
  store: InFlightStore,
  opts: { fingerprint: string; agentId: string },
): Promise<void> {
  await store.releaseFingerprint(opts.fingerprint);
  await store.decrAgent(opts.agentId);
}

/** Process-local fallback. TTLs are irrelevant here (one process). */
export class InMemoryInFlightStore implements InFlightStore {
  #fingerprints = new Set<string>();
  #agents = new Map<string, number>();

  async reserveFingerprint(fp: string): Promise<boolean> {
    if (this.#fingerprints.has(fp)) return false;
    this.#fingerprints.add(fp);
    return true;
  }
  async releaseFingerprint(fp: string): Promise<void> {
    this.#fingerprints.delete(fp);
  }
  async incrAgent(agentId: string): Promise<number> {
    const n = (this.#agents.get(agentId) ?? 0) + 1;
    this.#agents.set(agentId, n);
    return n;
  }
  async decrAgent(agentId: string): Promise<void> {
    const n = (this.#agents.get(agentId) ?? 1) - 1;
    if (n <= 0) this.#agents.delete(agentId);
    else this.#agents.set(agentId, n);
  }
}
