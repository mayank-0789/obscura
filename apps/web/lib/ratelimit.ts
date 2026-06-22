import "server-only";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { env } from "@/lib/env";
import { InMemoryInFlightStore, type InFlightStore } from "@/lib/inflight";

let redis: Redis | null = null;
const limiters = new Map<string, Ratelimit>();

function getRedis(): Redis | null {
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) return null;
  if (!redis) {
    redis = new Redis({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
    });
  }
  return redis;
}

/** True when a real Redis is configured. Money-out paths (cash-out) fail closed
 *  without it — `tryAcquireLock` degrades to a no-op when Redis is absent, which
 *  would silently disable the per-merchant cash-out lock. */
export function hasRedis(): boolean {
  return getRedis() !== null;
}

function getLimiter(
  name: string,
  max: number,
  window: Parameters<typeof Ratelimit.slidingWindow>[1],
): Ratelimit | null {
  const client = getRedis();
  if (!client) return null;

  const cacheKey = `${name}:${max}:${window}`;
  const existing = limiters.get(cacheKey);
  if (existing) return existing;

  const limiter = new Ratelimit({
    redis: client,
    limiter: Ratelimit.slidingWindow(max, window),
    prefix: `obscura:rl:${name}`,
    analytics: false,
  });
  limiters.set(cacheKey, limiter);
  return limiter;
}

// Allows when Upstash env vars are unset (dev).
export async function checkLimit(
  name: string,
  key: string,
  max: number,
  window: Parameters<typeof Ratelimit.slidingWindow>[1],
): Promise<boolean> {
  const limiter = getLimiter(name, max, window);
  if (!limiter) return true;
  const { success } = await limiter.limit(key);
  return success;
}

// --- In-flight spend guard (multi-instance via Redis; in-memory fallback) ---

class RedisInFlightStore implements InFlightStore {
  constructor(private readonly redis: Redis) {}

  async reserveFingerprint(fp: string, ttlMs: number): Promise<boolean> {
    // SET NX PX — atomic "reserve if absent" with a TTL so a crashed request
    // can't leak the reservation forever.
    const res = await this.redis.set(`inflight:fp:${fp}`, "1", {
      nx: true,
      px: ttlMs,
    });
    return res === "OK";
  }
  async releaseFingerprint(fp: string): Promise<void> {
    await this.redis.del(`inflight:fp:${fp}`);
  }
  async incrAgent(agentId: string, ttlMs: number): Promise<number> {
    const key = `inflight:agent:${agentId}`;
    const n = await this.redis.incr(key);
    if (n === 1) await this.redis.pexpire(key, ttlMs);
    return n;
  }
  async decrAgent(agentId: string): Promise<void> {
    const key = `inflight:agent:${agentId}`;
    const n = await this.redis.decr(key);
    if (n <= 0) await this.redis.del(key);
  }
}

// One shared in-memory store so single-process dedup still holds without Redis.
const memInFlightStore = new InMemoryInFlightStore();

export function getInFlightStore(): InFlightStore {
  const client = getRedis();
  return client ? new RedisInFlightStore(client) : memInFlightStore;
}

// --- Cross-instance mutex (e.g. prevent overlapping claim-daemon runs) ---

// Compare-and-delete so a holder only ever releases ITS OWN lock — if the TTL
// expired mid-task and another acquirer took over, the late releaser is a no-op
// (an unconditional DEL would otherwise free someone else's lock).
const RELEASE_LOCK_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/** Try to acquire a lock. Returns a fencing token if acquired, else null. Without
 * Redis (dev/single process) returns a token — there's no cross-instance overlap
 * to guard (money-out paths fail closed separately via `hasRedis`). */
export async function tryAcquireLock(
  key: string,
  ttlMs: number,
): Promise<string | null> {
  const token = crypto.randomUUID();
  const client = getRedis();
  if (!client) return token;
  const res = await client.set(`lock:${key}`, token, { nx: true, px: ttlMs });
  return res === "OK" ? token : null;
}

/** Release a lock only if `token` still owns it (pass the token from acquire). */
export async function releaseLock(key: string, token: string): Promise<void> {
  const client = getRedis();
  if (client) {
    await client.eval(RELEASE_LOCK_LUA, [`lock:${key}`], [token]);
  }
}

// --- SIWS single-use nonce ---

/** Store a server-issued sign-in nonce with a TTL. No-op without Redis (dev). */
export async function issueNonce(nonce: string, ttlMs: number): Promise<void> {
  const client = getRedis();
  if (client) await client.set(`siws:nonce:${nonce}`, "1", { px: ttlMs });
}

/** Consume a nonce once (get+del). True if it was issued and unused. Without
 *  Redis (dev) returns true — prod requires Redis via the boot guard. */
export async function consumeNonce(nonce: string): Promise<boolean> {
  const client = getRedis();
  if (!client) return true;
  return (await client.getdel(`siws:nonce:${nonce}`)) !== null;
}
