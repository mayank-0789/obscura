CREATE TABLE "payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"destination_wallet" text NOT NULL,
	"gross_usdg" bigint NOT NULL,
	"net_usdg" bigint NOT NULL,
	"fee_usdg" bigint NOT NULL,
	"queue_signature" text,
	"callback_signature" text,
	"callback_status" text,
	"status" "tx_status" DEFAULT 'pending' NOT NULL,
	"idempotency_key" text,
	"memo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payouts_merchant_id_created_at_idx" ON "payouts" USING btree ("merchant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_merchant_idem_key_idx" ON "payouts" USING btree ("merchant_id","idempotency_key") WHERE "payouts"."idempotency_key" is not null and "payouts"."status" <> 'failed';