CREATE TABLE "stock_adjustment_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"limit_kobo" bigint NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"set_by" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_write_offs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"return_line_id" uuid,
	"status" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"requested_by" uuid NOT NULL,
	"trading_day" date NOT NULL,
	"device_id" uuid,
	"limit_kobo" bigint NOT NULL,
	"average_millikobo" bigint,
	"value_kobo" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"decision_note" text,
	"posted_at" timestamp with time zone,
	CONSTRAINT "stock_write_offs_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
ALTER TABLE "stock_adjustment_settings" ADD CONSTRAINT "stock_adjustment_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_settings" ADD CONSTRAINT "stock_adjustment_settings_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_write_offs" ADD CONSTRAINT "stock_write_offs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_write_offs" ADD CONSTRAINT "stock_write_offs_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_write_offs" ADD CONSTRAINT "stock_write_offs_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_adjustment_settings_station_idx" ON "stock_adjustment_settings" USING btree ("tenant_id","station_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_write_offs_return_line_key" ON "stock_write_offs" USING btree ("tenant_id","return_line_id") WHERE "stock_write_offs"."return_line_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "stock_write_offs_station_status_idx" ON "stock_write_offs" USING btree ("tenant_id","station_id","status");--> statement-breakpoint
-- INV-06, INV-07: write-offs and the station's adjustment limit. A posted write-off adds a 'write_off' entry
-- (negative, dated when it was asked for); a damaged return's write-off adds none. One-way, like every migration
-- here. To undo by hand: drop the triggers and both tables, and restore the 0040 stock_ledger_check.
ALTER TABLE stock_ledger DROP CONSTRAINT stock_ledger_check;
--> statement-breakpoint
ALTER TABLE stock_ledger ADD CONSTRAINT stock_ledger_check CHECK (
  quantity_milli <> 0
  AND entry_type IN ('sale', 'sale_void', 'return', 'receipt', 'reversal', 'opening', 'count', 'count_correction', 'write_off')
  AND (entry_type = 'reversal') = (reverses_id IS NOT NULL)
  AND (entry_type IN ('opening', 'count', 'count_correction')) = (count_line_id IS NOT NULL)
  AND (entry_type <> 'write_off' OR quantity_milli < 0));
--> statement-breakpoint
ALTER TABLE stock_adjustment_settings ADD CONSTRAINT stock_adjustment_settings_check CHECK (limit_kobo >= 0);
--> statement-breakpoint
ALTER TABLE stock_write_offs ADD CONSTRAINT stock_write_offs_check CHECK (
  quantity_milli > 0
  AND reason IN ('damaged', 'expired', 'internal_use', 'theft', 'other')
  AND status IN ('pending_approval', 'posted', 'rejected')
  AND limit_kobo >= 0
  AND (average_millikobo IS NULL OR average_millikobo >= 0)
  AND (value_kobo IS NULL OR value_kobo >= 0)
  AND (return_line_id IS NULL OR reason = 'damaged'));
--> statement-breakpoint
-- Tenant data under RLS. A station's limit is never changed, only followed by a newer one; a write-off changes
-- only by its decision.
SELECT app_private.enable_tenant_rls('stock_adjustment_settings');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_write_offs');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_adjustment_settings FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_write_offs FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status, decided_at, decided_by, decision_note, posted_at) ON stock_write_offs TO app_user;
--> statement-breakpoint
CREATE TRIGGER stock_adjustment_settings_append_only BEFORE UPDATE OR DELETE ON stock_adjustment_settings
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_write_offs_no_delete BEFORE DELETE ON stock_write_offs
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_adjustment_settings_no_truncate BEFORE TRUNCATE ON stock_adjustment_settings
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_write_offs_no_truncate BEFORE TRUNCATE ON stock_write_offs
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- INV-07: a storekeeper's phone asks for write-offs offline and sees its station's.
ALTER PUBLICATION powersync ADD TABLE stock_write_offs;
