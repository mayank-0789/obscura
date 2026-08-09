import { describe, it, expect } from "vitest";
import {
  notePosition,
  confirmedPositions,
  filterUnconfirmedNotes,
  isNullifierAlreadyBurnt,
  isNullifierReserved,
  failureReasonOf,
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

describe("isNullifierReserved — the stranded-note bug", () => {
  // Devnet-verified 2026-08-09: a claim whose Arcium MPC computation times out leaves the
  // relayer holding a nullifier RESERVATION. Every later burn for that note is rejected,
  // and the SDK THROWS rather than returning a failed batch. Three retries over ~45s all
  // failed identically and the merchant's balance never moved.
  const RESERVED =
    "nullifier 4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7:" +
    "oRAF5yqavFR5MUSut6SMiN/4C1f3Hbab0ae43ZjGdyk= already reserved: service error";

  it("recognises the real relayer message", () => {
    expect(isNullifierReserved(RESERVED)).toBe(true);
  });

  it("is NOT confused with already-burnt — conflating them loses money", () => {
    // "already burnt" = funds ARE claimed, note spent, benign.
    // "already reserved" = funds NOT claimed, note still scannable, merchant unpaid.
    // Marking a reserved note as claimed would strand the merchant's earnings silently.
    expect(isNullifierAlreadyBurnt(RESERVED)).toBe(false);
    expect(isNullifierReserved("NullifierAlreadyBurnt")).toBe(false);
    expect(isNullifierReserved('{"Custom":28004}')).toBe(false);
  });

  it("handles empty/nullish", () => {
    expect(isNullifierReserved(null)).toBe(false);
    expect(isNullifierReserved(undefined)).toBe(false);
    expect(isNullifierReserved("")).toBe(false);
  });

  it("is case-insensitive", () => {
    expect(isNullifierReserved("Nullifier X ALREADY RESERVED: service error")).toBe(true);
  });
});

describe("failureReasonOf", () => {
  it("reads a thrown Error's message — the SDK throws, it does not return a reason", () => {
    expect(failureReasonOf(new Error("already reserved: service error"))).toContain(
      "already reserved",
    );
  });
  it("passes strings through and stringifies the rest", () => {
    expect(failureReasonOf("boom")).toBe("boom");
    expect(failureReasonOf(null)).toBe("");
    expect(failureReasonOf(undefined)).toBe("");
    expect(failureReasonOf({ toString: () => "obj" })).toBe("obj");
  });
});

describe("per-note isolation must survive a THROW, not just a failed batch", () => {
  // The daemon burns one note per call so a bad note "only rejects itself". That holds
  // for a RETURNED failure. It did NOT hold for a thrown one: the throw escaped the loop
  // and aborted the merchant's whole tick. Because the stuck note sorts first every scan,
  // it blocked every later note for that merchant permanently.
  async function drainNotes(
    notes: readonly string[],
    burn: (n: string) => Promise<string>,
  ) {
    const claimed: string[] = [];
    let reservedStuck = 0;
    let failed = 0;
    for (const note of notes) {
      try {
        claimed.push(await burn(note));
      } catch (err) {
        const reason = failureReasonOf(err);
        if (isNullifierReserved(reason)) reservedStuck += 1;
        else failed += 1;
        continue; // <- the fix
      }
    }
    return { claimed, reservedStuck, failed };
  }

  const burnWithStuckFirst = async (n: string) => {
    if (n === "stuck") throw new Error("nullifier abc already reserved: service error");
    return n;
  };

  it("claims every healthy note even when the FIRST one is permanently stuck", async () => {
    const r = await drainNotes(["stuck", "n1", "n2", "n3"], burnWithStuckFirst);
    expect(r.claimed).toEqual(["n1", "n2", "n3"]);
    expect(r.reservedStuck).toBe(1);
    expect(r.failed).toBe(0);
  });

  it("without the catch, one stuck note strands all the others", async () => {
    // Demonstrates the pre-fix behaviour, so the regression is unmistakable.
    const claimed: string[] = [];
    await expect(
      (async () => {
        for (const n of ["stuck", "n1", "n2"]) claimed.push(await burnWithStuckFirst(n));
      })(),
    ).rejects.toThrow(/already reserved/);
    expect(claimed).toEqual([]); // n1 and n2 never even attempted
  });

  it("an unrelated throw is counted as a failure, not silently swallowed", async () => {
    const r = await drainNotes(["boom", "n1"], async (n) => {
      if (n === "boom") throw new Error("indexer 500");
      return n;
    });
    expect(r.claimed).toEqual(["n1"]);
    expect(r.failed).toBe(1);
    expect(r.reservedStuck).toBe(0);
  });
});
