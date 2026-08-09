import "server-only";
import { eq, sql } from "drizzle-orm";
import type { StorageBackend } from "@umbra-privacy/sdk/store-adapters";
import { db, umbraKv } from "@/lib/db";

// Postgres implementation of the Umbra SDK's `StorageBackend` — a deliberately
// dumb blob store: read / write / delete by opaque key, no queries, no listing.
//
// Why this exists: the SDK's persistence defaults are in-memory closures, which
// its own docs describe as "suitable for ephemeral use", with production
// integrators expected to inject a real backend. Running the defaults is what
// makes the scanner re-walk the entire mixer tree on every claim-daemon tick, and
// what forced the claimed_notes ledger to stop us re-proving notes we had already
// burnt. With a durable backend the SDK tracks scan ranges and the nullifier
// lifecycle itself.
//
// We never interpret the contents. The SDK owns the layout and encrypts payloads
// at rest (BlobCipher), so this table holds ciphertext we cannot read — which is
// also why it is safe for it to live in the same database as the audit log.

/**
 * A blob store scoped to one subject.
 *
 * @param namespace opaque prefix, e.g. `agent:<uuid>`. Every key is prefixed with
 *   it so two subjects sharing this table can never read or clobber each other —
 *   important because each subject has its own master seed and therefore its own
 *   encryption keys; a collision would surface as an undecryptable blob.
 */
export function createPostgresStorageBackend(namespace: string): StorageBackend {
  const scoped = (key: string) => `${namespace}:${key}`;

  return {
    async read(key: string): Promise<Uint8Array | null> {
      const [row] = await db
        .select({ value: umbraKv.value })
        .from(umbraKv)
        .where(eq(umbraKv.key, scoped(key)))
        .limit(1);
      if (!row) return null;
      return new Uint8Array(Buffer.from(row.value, "base64"));
    },

    async write(key: string, data: Uint8Array): Promise<void> {
      // Base64 keeps the column `text`, which keeps pglite (used by the test
      // harness) and Postgres on the same code path.
      const value = Buffer.from(data).toString("base64");
      await db
        .insert(umbraKv)
        .values({ key: scoped(key), value })
        .onConflictDoUpdate({
          target: umbraKv.key,
          set: { value, updatedAt: sql`now()` },
        });
    },

    async delete(key: string): Promise<void> {
      await db.delete(umbraKv).where(eq(umbraKv.key, scoped(key)));
    },
  };
}

/** Namespace for a subject's blobs. Mirrors the HMAC domain separation on keys. */
export function storeNamespace(
  subject: "agent" | "merchant",
  subjectId: string,
): string {
  return `umbra/v1/${subject}/${subjectId}`;
}
