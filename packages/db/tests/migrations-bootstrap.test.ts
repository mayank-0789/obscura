import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Guards the invariant that lets a FRESH database bootstrap.
 *
 * drizzle-orm applies every pending migration inside ONE transaction
 * (`pg-core/dialect.js` → `session.transaction(...)` wrapping the whole loop). Postgres
 * rejects any use of an enum value added by `ALTER TYPE ... ADD VALUE` in the same
 * transaction that added it:
 *
 *     ERROR: unsafe use of new value "uncertain" of enum type tx_status
 *     HINT:  New enum values must be committed before they can be used.
 *
 * Splitting the ADD VALUE and its use into separate migration FILES does not help — they
 * still share the transaction. It only ever worked because production applies migrations
 * incrementally, one deploy at a time, so the value was committed long before the file
 * that used it existed. A fresh database replays all of them at once and fails.
 *
 * That made `pnpm db:migrate` unable to create a new environment at all: new staging,
 * disaster recovery, a new contributor's laptop.
 *
 * The rule below is what keeps both paths working: every value introduced by ADD VALUE
 * must ALSO be declared in that type's CREATE TYPE, in the same position. Fresh databases
 * get it at creation; existing ones already have it and skip the idempotent ADD VALUE.
 */

const MIGRATIONS_DIR = join(__dirname, "..", "migrations");

type Journal = { entries: { idx: number; tag: string }[] };

function migrationsInOrder(): { tag: string; sql: string }[] {
  const journal = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
  ) as Journal;
  return journal.entries
    .sort((a, b) => a.idx - b.idx)
    .map((e) => ({
      tag: e.tag,
      sql: readFileSync(join(MIGRATIONS_DIR, `${e.tag}.sql`), "utf8"),
    }));
}

/** Enum values declared by CREATE TYPE, keyed by type name. */
function createdEnums(all: { sql: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const re =
    /CREATE\s+TYPE\s+(?:"?public"?\.)?"?(\w+)"?\s+AS\s+ENUM\s*\(([^)]*)\)/gi;
  for (const { sql } of all) {
    for (const m of sql.matchAll(re)) {
      const values = [...m[2]!.matchAll(/'([^']*)'/g)].map((v) => v[1]!);
      out.set(m[1]!, values);
    }
  }
  return out;
}

/** Values introduced by ALTER TYPE ... ADD VALUE. */
function addedEnumValues(
  all: { tag: string; sql: string }[],
): { tag: string; type: string; value: string; idempotent: boolean }[] {
  const re =
    /ALTER\s+TYPE\s+(?:"?public"?\.)?"?(\w+)"?\s+ADD\s+VALUE\s+(IF\s+NOT\s+EXISTS\s+)?'([^']+)'/gi;
  const out: { tag: string; type: string; value: string; idempotent: boolean }[] = [];
  for (const { tag, sql } of all) {
    // ignore commented-out lines so prose explaining the rule never trips it
    const live = sql
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("--"))
      .join("\n");
    for (const m of live.matchAll(re)) {
      out.push({
        tag,
        type: m[1]!,
        value: m[3]!,
        idempotent: Boolean(m[2]),
      });
    }
  }
  return out;
}

describe("migration chain can bootstrap a fresh database", () => {
  const all = migrationsInOrder();

  it("reads the journal and every referenced file", () => {
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((m) => m.sql.length > 0)).toBe(true);
  });

  it("every ADD VALUE enum value is also declared at CREATE TYPE", () => {
    const created = createdEnums(all);
    const offenders = addedEnumValues(all).filter(
      ({ type, value }) => !(created.get(type) ?? []).includes(value),
    );

    expect(
      offenders.map((o) => `${o.tag}: ${o.type} += '${o.value}' not in CREATE TYPE`),
    ).toEqual([]);
  });

  it("every ADD VALUE is idempotent, so replaying it on a fresh database is a no-op", () => {
    const offenders = addedEnumValues(all)
      .filter((a) => !a.idempotent)
      .map((a) => `${a.tag}: ALTER TYPE ${a.type} ADD VALUE '${a.value}' needs IF NOT EXISTS`);

    expect(offenders).toEqual([]);
  });

  it("detects the historical failures if they were reintroduced", () => {
    // Proves the checks above have teeth rather than passing vacuously.
    const broken = [
      {
        tag: "0000_x",
        sql: `CREATE TYPE "public"."tx_status" AS ENUM('pending', 'confirmed', 'failed');`,
      },
      { tag: "0004_x", sql: `ALTER TYPE "public"."tx_status" ADD VALUE 'uncertain';` },
    ];
    const created = createdEnums(broken);
    const added = addedEnumValues(broken);

    expect(added).toHaveLength(1);
    expect(added[0]!.idempotent).toBe(false);
    expect(created.get("tx_status")).not.toContain("uncertain");
  });

  it("ignores ADD VALUE mentioned inside comments", () => {
    const commented = [
      { tag: "0011_x", sql: `-- ALTER TYPE "public"."foo" ADD VALUE 'bar';\nSELECT 1;` },
    ];
    expect(addedEnumValues(commented)).toEqual([]);
  });
});
