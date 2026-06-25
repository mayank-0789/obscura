import "server-only";
import { eq } from "drizzle-orm";
import {
  db,
  merchants,
  merchantApiKeys,
  users,
  type Merchant,
  type User,
} from "@/lib/db";
import { generateMerchantApiKey } from "@/lib/merchant-keys";
import { registerMerchantPayoutAddress } from "@/lib/helius";
import {
  deriveMerchantEtaAddress,
  fundSubjectAddressIfNeeded,
  registerSubjectOnUmbra,
} from "@/lib/umbra";

/** Code-only — callers bubble `err.message` into HTTP responses. */
export class MerchantProvisionError extends Error {
  constructor(
    public readonly code:
      | "wallet_creation_failed"
      | "db_insert_failed",
  ) {
    super(code);
    this.name = "MerchantProvisionError";
  }
}

/** 1:1 lookup — a user has at most one merchant. Null if not registered yet. */
export async function getMerchantByOwner(
  userId: string,
): Promise<Merchant | null> {
  const [row] = await db
    .select()
    .from(merchants)
    .where(eq(merchants.ownerUserId, userId))
    .limit(1);
  return row ?? null;
}

/** Pure derivation — no I/O, so the row can be inserted BEFORE any funding. */
function deriveMerchantWallet(): { merchantId: string; etaAddress: string } {
  const merchantId = crypto.randomUUID();
  return { merchantId, etaAddress: deriveMerchantEtaAddress(merchantId) };
}

/** Fund SOL + register on Umbra, then flip the row to 'active'. Idempotent —
 *  safe to re-run for a row left 'registering' by a failed earlier attempt. */
async function finishMerchantSetup(row: Merchant): Promise<Merchant> {
  try {
    await fundSubjectAddressIfNeeded(row.etaAddress);
    await registerSubjectOnUmbra("merchant", row.id);
  } catch (err) {
    console.error(
      `[merchants/provision] umbra setup failed for merchant=${row.id} (left 'registering'):`,
      err,
    );
    throw new MerchantProvisionError("wallet_creation_failed");
  }
  const [activated] = await db
    .update(merchants)
    .set({ umbraStatus: "active", umbraRegisteredAt: new Date() })
    .where(eq(merchants.id, row.id))
    .returning();
  return activated ?? row;
}

/** Derive wallet → register on Umbra → insert merchant (+ role bump) → mint
 *  first API key. Returns created:false, apiKey:null if it already exists. */
export async function provisionMerchant(
  user: User,
): Promise<{
  merchant: Merchant;
  created: boolean;
  apiKey: { plaintext: string } | null;
}> {
  const existing = await getMerchantByOwner(user.id);
  if (existing) {
    // T1-3 parity: a row left 'registering' by a failed earlier setup is resumed
    // (idempotent), not returned half-provisioned. 'active'/'deregistered' return as-is.
    if (existing.umbraStatus === "registering") {
      const activated = await finishMerchantSetup(existing);
      return { merchant: activated, created: false, apiKey: null };
    }
    return { merchant: existing, created: false, apiKey: null };
  }

  // T1-3: insert the row ('registering') BEFORE any funding/registration, so a
  // failed setup can't orphan treasury SOL at a merchantId that was never saved.
  const wallet = deriveMerchantWallet();
  const needsRoleBump = user.role === "user";

  let insertedRow: Merchant | undefined;
  try {
    if (needsRoleBump) {
      // Role bump atomic with the merchant insert.
      const insertResult = await db.transaction(async (tx) => {
        const rows = await tx
          .insert(merchants)
          .values({
            id: wallet.merchantId,
            ownerUserId: user.id,
            etaAddress: wallet.etaAddress,
            // Cash-out destination defaults to the owner's wallet; changeable later.
            payoutWallet: user.authId,
            umbraStatus: "registering",
          })
          .onConflictDoNothing({ target: merchants.ownerUserId })
          .returning();
        await tx
          .update(users)
          .set({ role: "both", updatedAt: new Date() })
          .where(eq(users.id, user.id));
        return rows;
      });
      insertedRow = insertResult[0];
    } else {
      const result = await db
        .insert(merchants)
        .values({
          id: wallet.merchantId,
          ownerUserId: user.id,
          etaAddress: wallet.etaAddress,
          payoutWallet: user.authId,
          umbraStatus: "registering",
        })
        .onConflictDoNothing({ target: merchants.ownerUserId })
        .returning();
      insertedRow = result[0];
    }
  } catch (err) {
    console.error("[merchants/provision] db insert", err);
    throw new MerchantProvisionError("db_insert_failed");
  }

  if (!insertedRow) {
    // Race-loser: the winning request owns provisioning (incl. finishing setup).
    const winner = await getMerchantByOwner(user.id);
    if (!winner) throw new MerchantProvisionError("db_insert_failed");
    return { merchant: winner, created: false, apiKey: null };
  }

  // We own the 'registering' row — now fund + register, then flip to 'active'.
  // A failure here leaves the row 'registering' (resumable above), NOT orphaned SOL.
  const activeRow = await finishMerchantSetup(insertedRow);
  console.info(
    `[merchants/provision] ✓ merchant=${activeRow.id} eta=${activeRow.etaAddress} active`,
  );

  // Mint the key AFTER setup so a setup failure can't lose the plaintext. (If a
  // resume path activates a row that never got a key, the merchant mints one via
  // POST /api/merchants/me/keys.) Outside any batch: a race-loser's row is dropped,
  // which would FK-trip a same-batch key insert.
  const apiKey = generateMerchantApiKey();
  let initialKeyMinted = false;
  try {
    await db.insert(merchantApiKeys).values({
      merchantId: activeRow.id,
      keyHash: apiKey.hash,
      label: "Initial key",
    });
    initialKeyMinted = true;
  } catch (err) {
    console.error(
      `[merchants/provision] initial api key insert failed for merchant=${activeRow.id}; ` +
        `merchant created without one (recoverable via POST /api/merchants/me/keys):`,
      err,
    );
  }

  // Helius push for legacy SPL transfers only; mixer payments don't surface here.
  void registerMerchantPayoutAddress(activeRow.etaAddress).catch((err) => {
    console.error(
      "[merchants/provision] helius register unexpected failure:",
      err,
    );
  });
  return {
    merchant: activeRow,
    created: true,
    apiKey: initialKeyMinted ? { plaintext: apiKey.plaintext } : null,
  };
}
