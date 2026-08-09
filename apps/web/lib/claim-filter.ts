// Pure helpers for deciding which scanned notes the claim daemon still needs to
// prove. Kept I/O-free so the decision is unit-testable without an Umbra client,
// a database, or a chain.
//
// This replaces the old `claimed_notes` ledger. That ledger existed only because
// the SDK's persistence defaults are in-memory, so nothing remembered which notes
// we had already burnt across ticks — and it decided "already claimed" by
// string-matching `"0x6d64"` / `'"custom":28004'` inside a transaction-simulation
// error blob, with a comment conceding those digits could coincide with unrelated
// numbers in the same payload.
//
// With a durable nullifier store the SDK tracks the claim lifecycle itself
// (scanned -> submitted -> processing -> confirmed | failed | timed-out), so the
// authoritative answer comes from `nullifierStore.filterByState(["confirmed"])`
// instead of a parsed error string.
//
// SAFETY DIRECTION: we only ever drop notes the store reports as *confirmed*.
// A note the store has never seen always survives the filter, so a bug here
// wastes a proof — it can never strand funds by skipping an unclaimed note.

/** Canonical position key `"<treeIndex>:<insertionIndex>"`. */
export function notePosition(n: {
  treeIndex: string | number | bigint;
  insertionIndex: string | number | bigint;
}): string {
  return `${String(n.treeIndex)}:${String(n.insertionIndex)}`;
}

/**
 * Project the SDK's canonical UTXO keys down to position keys we can compare
 * against scanned notes.
 *
 * The SDK's `UtxoKey` also encodes network and signer address; we deliberately
 * compare on position only, because the store is already namespaced per subject
 * (see `lib/umbra-store`) so every key it returns belongs to this subject.
 *
 * @param parse the SDK's `parseUtxoKey`, injected so this stays pure/testable.
 */
export function confirmedPositions<K>(
  confirmedKeys: Iterable<K>,
  parse: (key: K) => { treeIndex: bigint | number; insertionIndex: bigint | number },
): Set<string> {
  const out = new Set<string>();
  for (const key of confirmedKeys) {
    try {
      out.add(notePosition(parse(key)));
    } catch {
      // A key we can't parse is simply not treated as confirmed — fail toward
      // re-proving rather than toward skipping.
    }
  }
  return out;
}

/**
 * Keep only notes that are NOT already confirmed-spent.
 *
 * A note absent from `confirmed` always survives — that is the invariant that
 * keeps funds from being stranded.
 */
export function filterUnconfirmedNotes<
  T extends {
    treeIndex: string | number | bigint;
    insertionIndex: string | number | bigint;
  },
>(scanned: readonly T[], confirmed: ReadonlySet<string>): T[] {
  return scanned.filter((n) => !confirmed.has(notePosition(n)));
}

/**
 * True when a relayer burn was rejected because the note's nullifier is already
 * spent on-chain (Anchor `NullifierAlreadyBurnt`, 28004 / 0x6d64).
 *
 * NOTE ON SCOPE: this is now ONLY used to decide whether the tick should alert.
 * It is no longer load-bearing for correctness — the nullifier store, not this
 * matcher, decides what has been claimed. It exists because a note burnt on-chain
 * but not yet reflected in a freshly-seeded store would otherwise page someone for
 * a benign condition.
 *
 * Matches only unambiguous forms — never a bare "28004", since the reason string
 * embeds a simulation blob (compute units, balances, sizes) whose digits could
 * coincide.
 */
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

/**
 * True when the RELAYER refuses a burn because it still holds a reservation on the
 * note's nullifier:
 *
 *     nullifier <mint>:<b64> already reserved: service error
 *
 * This is NOT the same as `isNullifierAlreadyBurnt`, and conflating them loses money.
 * "Already burnt" means the funds ARE claimed and the note is spent — benign. "Already
 * reserved" means a previous burn attempt was accepted by the relayer, timed out before
 * the Arcium MPC computation finalized, and the reservation was never released. The funds
 * are NOT claimed: the note is still scannable and the merchant's ETA is still
 * uninitialized. Devnet-verified 2026-08-09 — three consecutive retries over ~45s all
 * rejected, and the balance never moved.
 *
 * It is also THROWN by the SDK rather than returned as a batch `failureReason`, which is
 * why the daemon must catch per note; see the loop in `api/cron/claim-daemon`.
 *
 * Treat it as transient-but-stuck: do not mark the note claimed, do not alert on the
 * first occurrence, and let a later tick retry once the reservation clears.
 */
export function isNullifierReserved(
  reason: string | null | undefined,
): boolean {
  if (!reason) return false;
  const r = reason.toLowerCase();
  return r.includes("already reserved");
}

/** Extract a failure reason from either a thrown error or a batch's failureReason. */
export function failureReasonOf(err: unknown): string {
  if (err == null) return "";
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}
