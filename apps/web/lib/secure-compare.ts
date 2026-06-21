import "server-only";
import { timingSafeEqual } from "node:crypto";

// Constant-time secret compare; burns a dummy compare on length mismatch so
// latency doesn't leak the length. Use instead of ===.
export function constantTimeEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    timingSafeEqual(Buffer.alloc(b.length), b);
    return false;
  }
  return timingSafeEqual(a, b);
}
