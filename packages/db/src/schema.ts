// Money is stablecoin base units (USDC, 6 decimals): $1 = 1_000_000. `*_usdg`
// column names are legacy unit labels, NOT the USDG token — the asset is USDC.
// `*_inr` paise columns are legacy Dodo, dropped once Dodo is gone.
// Soft deletes via status / revoked_at — avoid hard DELETEs.

import {
  pgTable,
  uuid,
  text,
  timestamp,
  bigint,
  jsonb,
  numeric,
  pgEnum,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const userRole = pgEnum("user_role", ["user", "merchant", "both"]);

export const agentStatus = pgEnum("agent_status", [
  "active",
  "paused",
  "cancelled",
]);

export const budgetPeriod = pgEnum("budget_period", ["monthly", "daily"]);

export const txKind = pgEnum("tx_kind", [
  "topup", // legacy (Dodo fiat); removed with Dodo
  "deposit", // direct on-chain USDC deposit (agent entry)
  "spend",
  "refund",
  "payout",
]);

export const txDirection = pgEnum("tx_direction", ["in", "out"]);

// 'uncertain' = reconcile aged out a pending spend whose settlement can't be
// proven on-chain (mixer hides it; Helius confirm missed). Terminal; manual review.
export const txStatus = pgEnum("tx_status", [
  "pending",
  "confirmed",
  "failed",
  "uncertain",
]);

export const apiStatus = pgEnum("api_status", ["active", "paused"]);

export const webhookProvider = pgEnum("webhook_provider", [
  "dodo",
  "helius",
]);

// 'deregistered' is forward-compat for Umbra; not exposed today.
export const umbraAccountStatus = pgEnum("umbra_account_status", [
  // T1-3: in-progress state — row exists before funding/registration completes,
  // so a crash can't strand SOL at an unsaved address. Only 'active' may transact.
  "registering",
  "active",
  "deregistered",
]);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Identity from Sign-In-With-Solana (SIWS): the wallet pubkey. Indexed unique.
    authId: text("auth_id").notNull(),
    email: text("email"),
    phone: text("phone"),
    role: userRole("role").notNull().default("user"),
    // Source of truth for onboarding done; the localStorage flag is a flicker hint.
    onboardedAt: timestamp("onboarded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("users_auth_id_idx").on(t.authId),
    index("users_email_idx").on(t.email),
  ],
);

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // Solana pubkey of the agent's Umbra-side keypair (derived server-side via HMAC).
    etaAddress: text("eta_address").notNull(),
    status: agentStatus("status").notNull().default("active"),
    umbraStatus: umbraAccountStatus("umbra_status")
      .notNull()
      .default("registering"),
    umbraRegisteredAt: timestamp("umbra_registered_at", { withTimezone: true }),
    // Devnet/staging test-fund airdrop (never set on mainnet — see lib/airdrop).
    // Signature = idempotency marker (NULL = not yet airdropped); usdg = amount
    // handed out (SUM across agents drives the total-handout cap).
    testAirdropSignature: text("test_airdrop_signature"),
    testAirdropUsdg: bigint("test_airdrop_usdg", { mode: "bigint" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("agents_user_id_idx").on(t.userId),
    uniqueIndex("agents_eta_address_idx").on(t.etaAddress),
  ],
);

export const budgets = pgTable(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    period: budgetPeriod("period").notNull().default("monthly"),
    capInr: bigint("cap_inr", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    capUsdg: bigint("cap_usdg", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    // Lazy reset inside x402/sign cap-check path (no cron).
    spentUsdg: bigint("spent_usdg", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    periodStart: timestamp("period_start", { withTimezone: true })
      .notNull()
      .defaultNow(),
    merchantAllowlist: jsonb("merchant_allowlist"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("budgets_agent_id_idx").on(t.agentId)],
);

export const agentApiKeys = pgTable(
  "agent_api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    keyHash: text("key_hash").notNull(),
    label: text("label"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("agent_api_keys_agent_id_idx").on(t.agentId)],
);

// Off-chain audit log; Solana is source of truth (reconciled daily).
export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    kind: txKind("kind").notNull(),
    direction: txDirection("direction").notNull(),
    amountUsdg: bigint("amount_usdg", { mode: "bigint" }).notNull(),
    amountInr: bigint("amount_inr", { mode: "bigint" }),
    rateSnapshot: numeric("rate_snapshot", { precision: 10, scale: 4 }),
    counterparty: text("counterparty").notNull(),
    merchantHost: text("merchant_host"),
    solanaSig: text("solana_sig"),
    queueSignature: text("queue_signature"),
    callbackSignature: text("callback_signature"),
    // 'finalized' = success; 'pruned' / 'timed_out' = uncertain (verify on-chain before retry).
    callbackStatus: text("callback_status"),
    dodoPaymentId: text("dodo_payment_id"),
    // Direct-deposit idempotency key = the on-chain deposit tx signature.
    // Unique (multiple NULLs allowed) — one credit per deposit tx.
    depositTxSignature: text("deposit_tx_signature"),
    // Spend idempotency key (client-supplied, x402/sign). DB backstop for the
    // Redis in-flight lock: one live charge per (agent, key). Null for deposits.
    idempotencyKey: text("idempotency_key"),
    // The budget period this spend hit (its period_start), so a later revert can
    // skip cross-period reverts without guessing from created_at.
    chargePeriodStart: timestamp("charge_period_start", { withTimezone: true }),
    status: txStatus("status").notNull().default("pending"),
    memo: text("memo"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  },
  (t) => [
    index("transactions_agent_id_created_at_idx").on(t.agentId, t.createdAt),
    // Allows multiple NULLs (pending txs).
    uniqueIndex("transactions_solana_sig_idx").on(t.solanaSig),
    // Dodo double-credit guard: only one INSERT with a given payment_id can survive.
    uniqueIndex("transactions_dodo_payment_id_idx").on(t.dodoPaymentId),
    // Direct-deposit double-credit guard (one tx per on-chain deposit signature).
    uniqueIndex("transactions_deposit_tx_signature_idx").on(t.depositTxSignature),
    // Spend double-charge backstop: one live charge per (agent, idempotency key).
    // Partial — failed rows drop out so a no-charge failure stays retryable.
    uniqueIndex("transactions_agent_idem_key_idx")
      .on(t.agentId, t.idempotencyKey)
      .where(
        sql`${t.idempotencyKey} is not null and ${t.status} <> 'failed'`,
      ),
    // Merchant-earnings query path.
    index("transactions_counterparty_confirmed_idx")
      .on(t.counterparty, t.status, t.createdAt.desc())
      .where(sql`${t.kind} = 'spend'`),
  ],
);

export const merchants = pgTable(
  "merchants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name"),
    // ETA→ETA mixer destination (derived server-side via HMAC).
    etaAddress: text("eta_address").notNull(),
    dodoAccountId: text("dodo_account_id"),
    // Cash-out destination wallet (owner address) the merchant withdraws ETA→ATA to.
    payoutWallet: text("payout_wallet"),
    umbraStatus: umbraAccountStatus("umbra_status")
      .notNull()
      .default("registering"),
    umbraRegisteredAt: timestamp("umbra_registered_at", { withTimezone: true }),
    // T0-4: claim-daemon fairness cursor. NULL = never swept → sorts first
    // (ORDER BY ... ASC NULLS FIRST) so no merchant is starved past the batch limit.
    lastClaimSweptAt: timestamp("last_claim_swept_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // 1:1 with users; double-POST race loses on ON CONFLICT.
    uniqueIndex("merchants_owner_user_id_idx").on(t.ownerUserId),
    uniqueIndex("merchants_eta_address_idx").on(t.etaAddress),
  ],
);

export const merchantApiKeys = pgTable(
  "merchant_api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    keyHash: text("key_hash").notNull(),
    label: text("label"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("merchant_api_keys_merchant_id_idx").on(t.merchantId)],
);

export const merchantApis = pgTable(
  "merchant_apis",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    endpoint: text("endpoint").notNull(),
    defaultPriceUsdg: bigint("default_price_usdg", {
      mode: "bigint",
    }).notNull(),
    status: apiStatus("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("merchant_apis_merchant_id_idx").on(t.merchantId),
    // Closes the TOCTOU window in the POST route.
    uniqueIndex("merchant_apis_merchant_id_endpoint_idx").on(
      t.merchantId,
      t.endpoint,
    ),
  ],
);

// Merchant cash-out (ETA→ATA withdrawal) audit + idempotency. Separate from the
// agent-keyed `transactions` table — a payout has no agent.
export const payouts = pgTable(
  "payouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    // Owner address the funds were withdrawn to (the merchant's payout wallet).
    destinationWallet: text("destination_wallet").notNull(),
    grossUsdg: bigint("gross_usdg", { mode: "bigint" }).notNull(),
    netUsdg: bigint("net_usdg", { mode: "bigint" }).notNull(),
    feeUsdg: bigint("fee_usdg", { mode: "bigint" }).notNull(),
    queueSignature: text("queue_signature"),
    callbackSignature: text("callback_signature"),
    callbackStatus: text("callback_status"),
    // Step B (SPL transfer own-ATA → payout wallet). Set once step B lands; the
    // Umbra withdraw only reaches the merchant's own ATA, so a second hop delivers.
    payoutTransferSignature: text("payout_transfer_signature"),
    status: txStatus("status").notNull().default("pending"),
    idempotencyKey: text("idempotency_key"),
    memo: text("memo"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  },
  (t) => [
    index("payouts_merchant_id_created_at_idx").on(t.merchantId, t.createdAt),
    // One live payout per (merchant, idempotency key); failed rows drop out so a
    // no-charge failure stays retryable (mirrors the spend backstop).
    uniqueIndex("payouts_merchant_idem_key_idx")
      .on(t.merchantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null and ${t.status} <> 'failed'`),
    // Hard invariant: at most ONE in-flight (pending/uncertain) payout per
    // merchant. Blocks concurrent double-withdraws regardless of Redis/lock state.
    uniqueIndex("payouts_merchant_open_idx")
      .on(t.merchantId)
      .where(sql`${t.status} in ('pending', 'uncertain')`),
  ],
);

export const webhookLog = pgTable(
  "webhook_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: webhookProvider("provider").notNull(),
    eventId: text("event_id").notNull(),
    payload: jsonb("payload").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Idempotency: re-delivery of same event is a no-op.
    uniqueIndex("webhook_log_provider_event_idx").on(t.provider, t.eventId),
    index("webhook_log_unprocessed_idx").on(t.processedAt),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

export type Agent = typeof agents.$inferSelect;
export type NewAgent = typeof agents.$inferInsert;

export type Budget = typeof budgets.$inferSelect;
export type NewBudget = typeof budgets.$inferInsert;

export type AgentApiKey = typeof agentApiKeys.$inferSelect;
export type NewAgentApiKey = typeof agentApiKeys.$inferInsert;

export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;

export type Merchant = typeof merchants.$inferSelect;
export type NewMerchant = typeof merchants.$inferInsert;

export type MerchantApiKey = typeof merchantApiKeys.$inferSelect;
export type NewMerchantApiKey = typeof merchantApiKeys.$inferInsert;

export type MerchantApi = typeof merchantApis.$inferSelect;
export type NewMerchantApi = typeof merchantApis.$inferInsert;

export type WebhookLog = typeof webhookLog.$inferSelect;
export type NewWebhookLog = typeof webhookLog.$inferInsert;

export type Payout = typeof payouts.$inferSelect;
export type NewPayout = typeof payouts.$inferInsert;

export type ClaimedNote = typeof claimedNotes.$inferSelect;
export type NewClaimedNote = typeof claimedNotes.$inferInsert;

export type UmbraKv = typeof umbraKv.$inferSelect;
export type NewUmbraKv = typeof umbraKv.$inferInsert;

// Backing store for the Umbra SDK's own persistence layer (`StorageBackend`):
// scan progress per tree and the nullifier claim-lifecycle state machine.
//
// The SDK ships in-memory defaults "suitable for ephemeral use" and expects
// production integrators to inject a real one. Running the defaults is why the
// scanner re-walks the whole mixer tree every tick and why we needed the
// claimed_notes ledger to avoid re-proving.
//
// Opaque blobs by key — the SDK owns the layout and encrypts payloads at rest
// (see BlobCipher), so nothing here is readable or interpretable by us. Values
// are base64 so the column stays text (and works under pglite in tests). Keys are
// namespaced per subject by the backend, so agents and merchants never collide.
export const umbraKv = pgTable("umbra_kv", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Claim-daemon ledger: one row per merchant payment note we've already claimed,
// so the daemon skips it before the ~22s burn proof (the storeless scanner
// re-sees every note each tick). A note is recorded only after a relayer-
// confirmed claim, so an unclaimed note is never skipped. We store only the
// note's PUBLIC on-chain tree position (never amounts/senders/decrypted data);
// treeIndex/insertionIndex are U32 — held as text so they round-trip exactly.
export const claimedNotes = pgTable(
  "claimed_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    treeIndex: text("tree_index").notNull(),
    insertionIndex: text("insertion_index").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // A note's identity is its (tree, insertion) position; one ledger row each.
    // Unique so the record-on-claim write is an idempotent no-op on re-see.
    uniqueIndex("claimed_notes_merchant_note_idx").on(
      t.merchantId,
      t.treeIndex,
      t.insertionIndex,
    ),
  ],
);
