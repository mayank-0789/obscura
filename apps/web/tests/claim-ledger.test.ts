import { describe, it, expect } from "vitest";
import {
  noteKey,
  filterUnclaimedNotes,
  isNullifierAlreadyBurnt,
} from "../lib/claim-ledger";

describe("noteKey", () => {
  it("keys on (treeIndex, insertionIndex)", () => {
    expect(noteKey({ treeIndex: 0, insertionIndex: 42 })).toBe("0:42");
  });

  it("stringifies uniformly across number, bigint, and text sources", () => {
    // The scanned note carries U32 numbers; the ledger stores text. Both must
    // produce the identical key or a claimed note would never match its record.
    const fromScan = noteKey({ treeIndex: 1, insertionIndex: 7 });
    const fromBigint = noteKey({ treeIndex: 1n, insertionIndex: 7n });
    const fromLedger = noteKey({ treeIndex: "1", insertionIndex: "7" });
    expect(fromScan).toBe(fromLedger);
    expect(fromBigint).toBe(fromLedger);
  });

  it("does not collide across distinct positions", () => {
    expect(noteKey({ treeIndex: 1, insertionIndex: 10 })).not.toBe(
      noteKey({ treeIndex: 10, insertionIndex: 1 }),
    );
  });
});

describe("filterUnclaimedNotes", () => {
  const fresh = { treeIndex: 0, insertionIndex: 5 };
  const claimed = { treeIndex: 0, insertionIndex: 3 };

  it("drops only notes present in the claimed set", () => {
    const claimedKeys = new Set([noteKey(claimed)]);
    const out = filterUnclaimedNotes([claimed, fresh], claimedKeys);
    expect(out).toEqual([fresh]);
  });

  // The regression this whole fix exists to prevent: a genuinely-unclaimed note
  // must ALWAYS survive filtering, or its funds get stranded.
  it("never drops a fresh note when the ledger is empty", () => {
    const out = filterUnclaimedNotes([fresh, claimed], new Set());
    expect(out).toEqual([fresh, claimed]);
  });

  it("keeps a fresh note even when other notes are already claimed", () => {
    const claimedKeys = new Set([noteKey(claimed)]);
    const out = filterUnclaimedNotes([fresh], claimedKeys);
    expect(out).toEqual([fresh]);
  });

  it("returns empty only when every scanned note is claimed", () => {
    const claimedKeys = new Set([noteKey(fresh), noteKey(claimed)]);
    expect(filterUnclaimedNotes([fresh, claimed], claimedKeys)).toEqual([]);
  });

  it("preserves scan order (per-tick slice takes the oldest unclaimed first)", () => {
    const a = { treeIndex: 0, insertionIndex: 1 };
    const b = { treeIndex: 0, insertionIndex: 2 };
    const c = { treeIndex: 0, insertionIndex: 4 };
    const out = filterUnclaimedNotes([a, b, c], new Set([noteKey(b)]));
    expect(out).toEqual([a, c]);
  });
});

describe("isNullifierAlreadyBurnt", () => {
  // The real relayer reason for an already-claimed note (captured on devnet):
  // a tx-simulation blob carrying the Anchor error + logs.
  const realBurntReason =
    'tx_pipeline: RPC error: sendTransaction error: {"code":-32002,"data":' +
    '{"err":{"InstructionError":[2,{"Custom":28004}]},"fee":65000,' +
    '"logs":["Program log: AnchorError thrown in .../existing_token_shared.rs:1320. ' +
    'Error Code: NullifierAlreadyBurnt. Error Number: 28004. Error Message: ' +
    'Nullifier already burnt.","Program ... failed: custom program error: 0x6d64"],' +
    '"unitsConsumed":349391}}';

  it("matches the real on-chain already-burnt rejection", () => {
    expect(isNullifierAlreadyBurnt(realBurntReason)).toBe(true);
  });

  it("matches on the Anchor name / message / hex alone", () => {
    expect(isNullifierAlreadyBurnt("Error Code: NullifierAlreadyBurnt")).toBe(true);
    expect(isNullifierAlreadyBurnt("Nullifier already burnt.")).toBe(true);
    expect(isNullifierAlreadyBurnt("custom program error: 0x6d64")).toBe(true);
  });

  it("does NOT match a bare 28004 that only appears in a numeric field", () => {
    // A DIFFERENT, retryable error whose simulation blob happens to contain the
    // digits 28004 in compute units — must not be mistaken for already-burnt, or
    // an unclaimed note would be wrongly retired.
    const coincidental =
      'tx_pipeline: RPC error: {"err":{"InstructionError":[2,{"Custom":6001}]},' +
      '"unitsConsumed":280041,"loadedAccountsDataSize":280040}';
    expect(isNullifierAlreadyBurnt(coincidental)).toBe(false);
  });

  it("does NOT match unrelated failures (they must surface, not be swallowed)", () => {
    expect(isNullifierAlreadyBurnt("relayer timeout")).toBe(false);
    expect(isNullifierAlreadyBurnt("insufficient funds for fees")).toBe(false);
    expect(isNullifierAlreadyBurnt(null)).toBe(false);
    expect(isNullifierAlreadyBurnt(undefined)).toBe(false);
    expect(isNullifierAlreadyBurnt("")).toBe(false);
  });
});
