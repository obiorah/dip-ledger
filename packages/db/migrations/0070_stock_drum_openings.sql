CREATE TABLE "stock_drum_openings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"drums_milli" bigint NOT NULL,
	"into_product_id" uuid NOT NULL,
	"litres_milli" bigint NOT NULL,
	"note" text,
	"opened_at" timestamp with time zone NOT NULL,
	"opened_by" uuid NOT NULL,
	"trading_day" date NOT NULL,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "opens_into_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "opens_into_milli" bigint;--> statement-breakpoint
ALTER TABLE "stock_drum_openings" ADD CONSTRAINT "stock_drum_openings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_drum_openings" ADD CONSTRAINT "stock_drum_openings_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_drum_openings" ADD CONSTRAINT "stock_drum_openings_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_drum_openings" ADD CONSTRAINT "stock_drum_openings_into_fk" FOREIGN KEY ("tenant_id","into_product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_drum_openings_product_idx" ON "stock_drum_openings" USING btree ("tenant_id","product_id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_opens_into_fk" FOREIGN KEY ("tenant_id","opens_into_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- BR-MRT-03, ADR 0037: opening a drum. Two new ledger entries share one opening: 'drum_out' takes whole drums off the
-- drum item and 'drum_in' puts their litres on the item it is sold loose as. One-way, like every migration here. To
-- undo by hand: drop the table and the two columns, and restore the 0059 check.
ALTER TABLE stock_ledger DROP CONSTRAINT stock_ledger_check;
--> statement-breakpoint
ALTER TABLE stock_ledger ADD CONSTRAINT stock_ledger_check CHECK (
  quantity_milli <> 0
  AND entry_type IN ('sale', 'sale_void', 'return', 'receipt', 'reversal', 'opening', 'count', 'count_correction', 'write_off', 'transfer_out', 'transfer_in', 'transfer_back', 'drum_out', 'drum_in')
  AND (entry_type = 'reversal') = (reverses_id IS NOT NULL)
  AND (entry_type IN ('opening', 'count', 'count_correction')) = (count_line_id IS NOT NULL)
  AND (entry_type NOT IN ('write_off', 'transfer_out', 'drum_out') OR quantity_milli < 0)
  AND (entry_type NOT IN ('transfer_in', 'transfer_back', 'drum_in') OR quantity_milli > 0));
--> statement-breakpoint
ALTER TABLE products ADD CONSTRAINT products_opens_into_check CHECK (
  (opens_into_id IS NULL) = (opens_into_milli IS NULL)
  AND (opens_into_id IS NULL OR (kind = 'mart' AND opens_into_id <> id AND opens_into_milli > 0)));
--> statement-breakpoint
-- Whole drums only.
ALTER TABLE stock_drum_openings ADD CONSTRAINT stock_drum_openings_check CHECK (
  drums_milli > 0 AND drums_milli % 1000 = 0 AND litres_milli > 0 AND product_id <> into_product_id);
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_drum_openings');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_drum_openings FROM app_user;
--> statement-breakpoint
CREATE TRIGGER stock_drum_openings_append_only BEFORE UPDATE OR DELETE ON stock_drum_openings
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_drum_openings_no_truncate BEFORE TRUNCATE ON stock_drum_openings
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
