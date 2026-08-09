import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeTestDb, type TestDb } from "../helpers/test-db";

// The Umbra SDK's StorageBackend contract is deliberately tiny — read / write /
// delete opaque blobs by key — but it is load-bearing: the scanner's resume
// ranges and the nullifier claim-lifecycle state machine both live behind it.
// Get it wrong and the daemon either re-walks the whole tree forever (the
// behaviour we're replacing) or, worse, believes a note is claimed when it isn't.

const h = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async () => {
  const real = await vi.importActual<typeof import("@obscura-app/db")>(
    "@obscura-app/db",
  );
  return { ...real, get db() { return h.db; } };
});

let tdb: TestDb;

beforeEach(async () => {
  tdb = await makeTestDb();
  h.db = tdb.db;
});
afterEach(async () => {
  await tdb.close();
  vi.clearAllMocks();
});

async function backend(ns: string) {
  const { createPostgresStorageBackend } = await import("@/lib/umbra-store");
  return createPostgresStorageBackend(ns);
}

describe("PostgresStorageBackend", () => {
  it("returns null for a key that was never written", async () => {
    const b = await backend("agent:a");
    expect(await b.read("missing")).toBeNull();
  });

  it("round-trips arbitrary bytes, including non-UTF8 and NUL", async () => {
    const b = await backend("agent:a");
    const payload = new Uint8Array([0, 1, 2, 250, 251, 255, 0, 128]);
    await b.write("blob", payload);
    const out = await b.read("blob");
    expect(out).toBeInstanceOf(Uint8Array);
    expect(Array.from(out!)).toEqual(Array.from(payload));
  });

  it("round-trips an empty blob without collapsing it to null", async () => {
    const b = await backend("agent:a");
    await b.write("empty", new Uint8Array([]));
    const out = await b.read("empty");
    expect(out).not.toBeNull();
    expect(out!.length).toBe(0);
  });

  it("overwrites in place rather than erroring on a duplicate key", async () => {
    const b = await backend("agent:a");
    await b.write("k", new Uint8Array([1]));
    await b.write("k", new Uint8Array([2, 3]));
    expect(Array.from((await b.read("k"))!)).toEqual([2, 3]);
  });

  it("deletes, and deleting a missing key is a no-op", async () => {
    const b = await backend("agent:a");
    await b.write("k", new Uint8Array([1]));
    await b.delete("k");
    expect(await b.read("k")).toBeNull();
    await expect(b.delete("k")).resolves.toBeUndefined();
  });

  it("isolates namespaces — two subjects cannot read or clobber each other", async () => {
    // This is the invariant that matters most: each subject has its own master
    // seed and therefore its own at-rest encryption key, so a key collision would
    // surface as an undecryptable blob rather than a clean error.
    const a = await backend("agent:aaa");
    const m = await backend("merchant:bbb");

    await a.write("scan-progress", new Uint8Array([1, 1, 1]));
    await m.write("scan-progress", new Uint8Array([2, 2, 2]));

    expect(Array.from((await a.read("scan-progress"))!)).toEqual([1, 1, 1]);
    expect(Array.from((await m.read("scan-progress"))!)).toEqual([2, 2, 2]);

    await a.delete("scan-progress");
    expect(await a.read("scan-progress")).toBeNull();
    // the other subject is untouched
    expect(Array.from((await m.read("scan-progress"))!)).toEqual([2, 2, 2]);
  });

  it("survives a large blob (shard manifests are not tiny)", async () => {
    const b = await backend("merchant:big");
    const payload = new Uint8Array(64 * 1024).map((_, i) => i % 256);
    await b.write("shard", payload);
    const out = await b.read("shard");
    expect(out!.length).toBe(payload.length);
    expect(Array.from(out!.slice(0, 8))).toEqual(Array.from(payload.slice(0, 8)));
  });
});
