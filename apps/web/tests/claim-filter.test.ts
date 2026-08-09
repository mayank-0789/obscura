import { describe, it, expect } from "vitest";
import {
  notePosition,
  confirmedPositions,
  filterUnconfirmedNotes,
  isNullifierAlreadyBurnt,
} from "../lib/claim-filter";

// The claim daemon drops notes before a ~22s burn proof, so this filter decides
// whether a merchant's funds get claimed. The asymmetry is the whole point:
// keeping a claimed note wastes a proof; dropping an UNCLAIMED note strands
// money. Every case below is written from that direction.

const note = (t: number | string, i: number | string) => ({
  treeIndex: t,
  insertionIndex: i,
});

describe("notePosition", () => {
  it("keys on (treeIndex, insertionIndex)", () => {
    expect(notePosition(note(0, 7))).toBe("0:7");
  });

  it("stringifies uniformly across number, bigint and text sources", () => {
    expect(notePosition(note(1, 2))).toBe(notePosition(note("1", "2")));
    expect(notePosition({ treeIndex: 1n, insertionIndex: 2n })).toBe("1:2");
  });

  it("does not collide across distinct positions", () => {
    // "1:23" vs "12:3" must not alias
    expect(notePosition(note(1, 23))).not.toBe(notePosition(note(12, 3)));
  });
});

describe("confirmedPositions", () => {
  const parse = (k: string) => {
    const [tree, insertion] = k.split("/");
    return { treeIndex: BigInt(tree!), insertionIndex: Number(insertion) };
  };

  it("projects SDK UTXO keys down to position keys", () => {
    const out = confirmedPositions(["0/1", "0/2", "3/9"], parse);
    expect([...out].sort()).toEqual(["0:1", "0:2", "3:9"]);
  });

  it("is empty for an empty input", () => {
    expect(confirmedPositions([], parse).size).toBe(0);
  });

  it("skips an unparseable key rather than treating it as confirmed", () => {
    // Fail toward re-proving, never toward skipping.
    const out = confirmedPositions(["0/1", "garbage"], (k) => {
      if (k === "garbage") throw new Error("bad key");
      return parse(k);
    });
    expect([...out]).toEqual(["0:1"]);
  });
});

describe("filterUnconfirmedNotes", () => {
  it("drops only notes present in the confirmed set", () => {
    const scanned = [note(0, 1), note(0, 2), note(0, 3)];
    const out = filterUnconfirmedNotes(scanned, new Set(["0:2"]));
    expect(out.map((n) => notePosition(n))).toEqual(["0:1", "0:3"]);
  });

  it("never drops a note when nothing is confirmed", () => {
    const scanned = [note(0, 1), note(0, 2)];
    expect(filterUnconfirmedNotes(scanned, new Set()).length).toBe(2);
  });

  it("keeps a fresh note even when others are confirmed", () => {
    const scanned = [note(0, 1), note(0, 2)];
    const out = filterUnconfirmedNotes(scanned, new Set(["0:1"]));
    expect(out.map((n) => notePosition(n))).toEqual(["0:2"]);
  });

  it("returns empty only when every scanned note is confirmed", () => {
    const scanned = [note(0, 1), note(0, 2)];
    expect(filterUnconfirmedNotes(scanned, new Set(["0:1", "0:2"])).length).toBe(0);
  });

  it("preserves scan order — the per-tick cap must take the oldest first", () => {
    const scanned = [note(0, 5), note(0, 1), note(0, 9)];
    const out = filterUnconfirmedNotes(scanned, new Set());
    expect(out.map((n) => notePosition(n))).toEqual(["0:5", "0:1", "0:9"]);
  });

  it("ignores a confirmed key that matches no scanned note", () => {
    const scanned = [note(0, 1)];
    expect(filterUnconfirmedNotes(scanned, new Set(["7:7"])).length).toBe(1);
  });
});

describe("isNullifierAlreadyBurnt (alert suppression only)", () => {
  it("matches the real on-chain already-burnt rejection", () => {
    expect(
      isNullifierAlreadyBurnt('Program failed: custom error {"Custom":28004}'),
    ).toBe(true);
  });

  it("matches the Anchor name, its message, or the hex code alone", () => {
    expect(isNullifierAlreadyBurnt("NullifierAlreadyBurnt")).toBe(true);
    expect(isNullifierAlreadyBurnt("nullifier already burnt")).toBe(true);
    expect(isNullifierAlreadyBurnt("Error Code: 0x6D64")).toBe(true);
  });

  it("does NOT match a bare 28004 buried in a simulation blob", () => {
    expect(
      isNullifierAlreadyBurnt("consumed 28004 of 200000 compute units"),
    ).toBe(false);
  });

  it("does NOT swallow unrelated failures", () => {
    expect(isNullifierAlreadyBurnt("relayer timeout")).toBe(false);
    expect(isNullifierAlreadyBurnt(null)).toBe(false);
    expect(isNullifierAlreadyBurnt(undefined)).toBe(false);
    expect(isNullifierAlreadyBurnt("")).toBe(false);
  });
});
