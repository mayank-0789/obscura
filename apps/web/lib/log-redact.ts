import "server-only";

/**
 * Truncate an on-chain address for logs so the payment graph can't be
 * reconstructed from log output. Keeps a short prefix for grep/debugging.
 * Exact amounts must simply be omitted from logs — there is no safe truncation
 * for a number, so don't log it at all on routine paths.
 */
export function shortAddr(addr: string | null | undefined): string {
  if (!addr) return "(none)";
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}…`;
}
