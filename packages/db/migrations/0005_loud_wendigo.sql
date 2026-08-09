ALTER TYPE "public"."tx_kind" ADD VALUE IF NOT EXISTS 'deposit' BEFORE 'spend';--> statement-breakpoint
ALTER TABLE "merchants" ADD COLUMN "payout_wallet" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "deposit_tx_signature" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "charge_period_start" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_deposit_tx_signature_idx" ON "transactions" USING btree ("deposit_tx_signature");