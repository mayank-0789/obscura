import "server-only";

// Truncate an on-chain address in logs (keep a short prefix) so the payment graph
// can't be rebuilt from logs. Amounts: just don't log them.
export function shortAddr(addr: string | null | undefined): string {
  if (!addr) return "(none)";
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}…`;
}
