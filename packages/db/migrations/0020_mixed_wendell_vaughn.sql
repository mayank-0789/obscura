ALTER TABLE "merchants" ADD COLUMN "legacy_eta_address" text;--> statement-breakpoint
ALTER TABLE "merchants" ADD COLUMN "custody_migrated_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "merchants_legacy_eta_address_idx" ON "merchants" USING btree ("legacy_eta_address");