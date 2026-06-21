import "server-only";
import { timingSafeEqual } from "node:crypto";

/**
 * Constant-time string compare for secrets/tokens. On a length mismatch it burns
 * a dummy compare against a zero buffer so response latency doesn't reveal the
 * expected length. Use this for every secret/token comparison — never `===`.
 */
export function constantTimeEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    timingSafeEqual(Buffer.alloc(b.length), b);
    return false;
  }
  return timingSafeEqual(a, b);
}
