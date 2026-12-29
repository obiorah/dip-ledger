CREATE TABLE "stock_count_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"count_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"counted_milli" bigint NOT NULL,
	"counted_at" timestamp with time zone NOT NULL,
	"counted_by" uuid NOT NULL,
	"unit_cost_kobo" bigint,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_count_items" (
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"count_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"start_on_hand_milli" bigint NOT NULL,
	CONSTRAINT "stock_count_items_pkey" PRIMARY KEY("tenant_id","count_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "stock_count_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"count_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"counted_milli" bigint NOT NULL,
	"counted_at" timestamp with time zone NOT NULL,
	"system_milli" bigint NOT NULL,
	"difference_milli" bigint NOT NULL,
	"average_millikobo" bigint,
	"cost_millikobo" bigint,
	CONSTRAINT "stock_count_lines_item_key" UNIQUE("tenant_id","count_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "stock_counts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"opening" boolean DEFAULT false NOT NULL,
	"category_id" uuid,
	"double_count" boolean DEFAULT false NOT NULL,
	"recount_differences" boolean DEFAULT false NOT NULL,
	"note" text,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"started_by" uuid NOT NULL,
	"trading_day" date NOT NULL,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"submitted_by" uuid,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"decision_note" text,
	"posted_at" timestamp with time zone,
	CONSTRAINT "stock_counts_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD COLUMN "count_line_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_count_entries" ADD CONSTRAINT "stock_count_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_entries" ADD CONSTRAINT "stock_count_entries_item_fk" FOREIGN KEY ("tenant_id","count_id","product_id") REFERENCES "public"."stock_count_items"("tenant_id","count_id","product_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_entries" ADD CONSTRAINT "stock_count_entries_count_fk" FOREIGN KEY ("tenant_id","station_id","count_id") REFERENCES "public"."stock_counts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_items" ADD CONSTRAINT "stock_count_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_items" ADD CONSTRAINT "stock_count_items_count_fk" FOREIGN KEY ("tenant_id","station_id","count_id") REFERENCES "public"."stock_counts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_items" ADD CONSTRAINT "stock_count_items_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_count_fk" FOREIGN KEY ("tenant_id","station_id","count_id") REFERENCES "public"."stock_counts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."product_categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_count_entries_count_idx" ON "stock_count_entries" USING btree ("tenant_id","count_id","product_id");--> statement-breakpoint
CREATE INDEX "stock_count_lines_item_idx" ON "stock_count_lines" USING btree ("tenant_id","station_id","product_id","counted_at");--> statement-breakpoint
CREATE INDEX "stock_counts_station_status_idx" ON "stock_counts" USING btree ("tenant_id","station_id","status");--> statement-breakpoint
-- INV-05, INV-06, BR-MRT-05: a posted count adds 'count' entries (the difference at the line's counted time),
-- an opening count adds 'opening' entries, and a sale or receipt entered after a count line but dated before it
-- adds a 'count_correction' in the same transaction. Each of the three names its count line; nothing else does.
-- One-way, like every migration here (drizzle-kit has no down migrations). To undo by hand: drop the triggers,
-- the four stock_count tables and stock_ledger.count_line_id, and restore the 0038 stock_ledger_check.
ALTER TABLE stock_ledger DROP CONSTRAINT stock_ledger_check;
--> statement-breakpoint
ALTER TABLE stock_ledger ADD CONSTRAINT stock_ledger_check CHECK (
  quantity_milli <> 0
  AND entry_type IN ('sale', 'sale_void', 'return', 'receipt', 'reversal', 'opening', 'count', 'count_correction')
  AND (entry_type = 'reversal') = (reverses_id IS NOT NULL)
  AND (entry_type IN ('opening', 'count', 'count_correction')) = (count_line_id IS NOT NULL));
--> statement-breakpoint
ALTER TABLE stock_counts ADD CONSTRAINT stock_counts_check CHECK (
  status IN ('open', 'pending_approval', 'posted', 'rejected', 'cancelled')
  AND kind IN ('full', 'cycle')
  AND (NOT opening OR kind = 'full'));
--> statement-breakpoint
ALTER TABLE stock_count_entries ADD CONSTRAINT stock_count_entries_check CHECK (
  round IN (1, 2) AND counted_milli >= 0 AND (unit_cost_kobo IS NULL OR unit_cost_kobo >= 0));
--> statement-breakpoint
ALTER TABLE stock_count_lines ADD CONSTRAINT stock_count_lines_check CHECK (
  counted_milli >= 0 AND difference_milli = counted_milli - system_milli
  AND (average_millikobo IS NULL OR average_millikobo >= 0) AND (cost_millikobo IS NULL OR cost_millikobo >= 0));
--> statement-breakpoint
-- Counts are tenant data under RLS. A count changes only by its status steps (submit, decide, post, cancel);
-- its items, entries and lines are never changed or removed.
SELECT app_private.enable_tenant_rls('stock_counts');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_count_items');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_count_entries');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_count_lines');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_counts FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_count_items FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_count_entries FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_count_lines FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status, submitted_at, submitted_by, decided_at, decided_by, decision_note, posted_at)
  ON stock_counts TO app_user;
--> statement-breakpoint
CREATE TRIGGER stock_counts_no_delete BEFORE DELETE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_count_items_append_only BEFORE UPDATE OR DELETE ON stock_count_items
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_count_entries_append_only BEFORE UPDATE OR DELETE ON stock_count_entries
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_count_lines_append_only BEFORE UPDATE OR DELETE ON stock_count_lines
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_counts_no_truncate BEFORE TRUNCATE ON stock_counts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_count_items_no_truncate BEFORE TRUNCATE ON stock_count_items
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_count_entries_no_truncate BEFORE TRUNCATE ON stock_count_entries
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_count_lines_no_truncate BEFORE TRUNCATE ON stock_count_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- INV-05: a storekeeper's phone counts offline (counting on the phone comes in the next PR, with its sync rules).
ALTER PUBLICATION powersync ADD TABLE stock_counts, stock_count_items, stock_count_entries;
