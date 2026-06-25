-- T1-13: make umbra_status NOT NULL with a default. Backfill any pre-existing
-- NULL rows to 'active' first (they were provisioned before this column was
-- enforced), else SET NOT NULL would error. Runs after 0011 commits the enum value.
UPDATE "agents" SET "umbra_status" = 'active' WHERE "umbra_status" IS NULL;--> statement-breakpoint
UPDATE "merchants" SET "umbra_status" = 'active' WHERE "umbra_status" IS NULL;--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "umbra_status" SET DEFAULT 'registering';--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "umbra_status" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "merchants" ALTER COLUMN "umbra_status" SET DEFAULT 'registering';--> statement-breakpoint
ALTER TABLE "merchants" ALTER COLUMN "umbra_status" SET NOT NULL;
