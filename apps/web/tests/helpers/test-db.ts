import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { schema, type DB } from "@obscura-app/db";

const MIGRATIONS_DIR = join(
  process.cwd(),
  "..",
  "..",
  "packages",
  "db",
  "migrations",
);

export type TestDb = {
  // pglite's drizzle instance is structurally compatible with the postgres-js DB
  // the production code is typed against; cast at the seam so tests exercise the
  // real query functions unchanged.
  db: DB;
  close: () => Promise<void>;
};

/**
 * Spin up an in-process Postgres (pglite), apply the real Drizzle migrations, and
 * return a drizzle db. No external DB / Docker needed. Each call is isolated.
 */
export async function makeTestDb(): Promise<TestDb> {
  const client = new PGlite();
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) await client.exec(trimmed);
    }
  }
  const db = drizzle(client, { schema }) as unknown as DB;
  return { db, close: () => client.close() };
}
