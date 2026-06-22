import "server-only";

// Truncate addresses in logs so the payment graph can't be rebuilt from them.
// Amounts: just don't log them.
export function shortAddr(addr: string | null | undefined): string {
  if (!addr) return "(none)";
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}…`;
}
