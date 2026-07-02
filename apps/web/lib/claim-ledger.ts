// Pure helpers for the claim daemon's "already-claimed" ledger, split out so the
// skip-before-proving logic is unit-testable without an Umbra client or DB.
//
// A payment note's stable identity is its PUBLIC position in the mixer tree
// (treeIndex + insertionIndex), mirroring the SDK's UtxoKey. That's all we key
// on — never amounts, senders, or decrypted data.

/** Canonical note key `"<treeIndex>:<insertionIndex>"`. Indices are U32 on the
 *  scanned note and text in the ledger; both are stringified so the two sources
 *  compare identically. */
export function noteKey(n: {
  treeIndex: string | number | bigint;
  insertionIndex: string | number | bigint;
}): string {
  return `${String(n.treeIndex)}:${String(n.insertionIndex)}`;
}

/** Keep only notes NOT already recorded as claimed. The scanner re-sees every
 *  note each tick; this drops the ones we've confirmed claimed so we never
 *  re-prove them. A note absent from `claimedKeys` (fresh or unclaimed) always
 *  survives — that's the invariant that keeps funds from being stranded. */
export function filterUnclaimedNotes<
  T extends { treeIndex: string | number | bigint; insertionIndex: string | number | bigint },
>(scanned: readonly T[], claimedKeys: ReadonlySet<string>): T[] {
  return scanned.filter((n) => !claimedKeys.has(noteKey(n)));
}

/** True when a relayer burn was rejected because the note's nullifier is already
 *  spent on-chain — the Umbra program's NullifierAlreadyBurnt (Anchor 28004 /
 *  0x6d64). Authoritative: a receiver note can only be spent by its merchant, so
 *  this means the merchant already holds the funds, and the daemon records it to
 *  stop re-proving. Matches only unambiguous forms — the Anchor name, its message,
 *  the custom-error-coded InstructionError, or the hex code — NOT a bare "28004",
 *  since the reason embeds a tx-simulation blob (compute units, balances, sizes)
 *  whose digits could coincide and wrongly retire an unclaimed note. Any other
 *  failure returns false so it surfaces as a real error rather than being swallowed. */
export function isNullifierAlreadyBurnt(
  reason: string | null | undefined,
): boolean {
  if (!reason) return false;
  const r = reason.toLowerCase();
  return (
    r.includes("nullifieralreadyburnt") ||
    r.includes("nullifier already burnt") ||
    r.includes('"custom":28004') ||
    r.includes("0x6d64")
  );
}
