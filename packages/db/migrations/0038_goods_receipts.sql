CREATE TABLE "goods_receipt_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"order_line_id" uuid,
	"product_id" uuid NOT NULL,
	"unit_id" uuid,
	"unit_name" text NOT NULL,
	"factor_milli" bigint NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"base_quantity_milli" bigint NOT NULL,
	"unit_cost_kobo" bigint NOT NULL,
	"cost_millikobo" bigint NOT NULL,
	"batch_no" text,
	"expires_on" date,
	"quantity_over" boolean DEFAULT false NOT NULL,
	"cost_over" boolean DEFAULT false NOT NULL,
	CONSTRAINT "goods_receipt_lines_line_key" UNIQUE("tenant_id","receipt_id","line_no")
);
--> statement-breakpoint
CREATE TABLE "goods_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"order_id" uuid,
	"supplier_invoice_no" text,
	"note" text,
	"status" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"received_by" uuid NOT NULL,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"decision_note" text,
	"reversed_at" timestamp with time zone,
	"reversed_by" uuid,
	"reverse_reason" text,
	CONSTRAINT "goods_receipts_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD COLUMN "reverses_id" uuid;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_receipt_fk" FOREIGN KEY ("tenant_id","station_id","receipt_id") REFERENCES "public"."goods_receipts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_unit_fk" FOREIGN KEY ("tenant_id","product_id","unit_id") REFERENCES "public"."product_units"("tenant_id","product_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_order_fk" FOREIGN KEY ("tenant_id","station_id","order_id") REFERENCES "public"."purchase_orders"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "goods_receipt_lines_order_line_idx" ON "goods_receipt_lines" USING btree ("tenant_id","order_line_id");--> statement-breakpoint
CREATE INDEX "goods_receipt_lines_product_idx" ON "goods_receipt_lines" USING btree ("tenant_id","product_id");--> statement-breakpoint
CREATE INDEX "goods_receipts_station_status_idx" ON "goods_receipts" USING btree ("tenant_id","station_id","status");--> statement-breakpoint
CREATE INDEX "goods_receipts_order_idx" ON "goods_receipts" USING btree ("tenant_id","order_id");--> statement-breakpoint
-- INV-01, INV-03 (ADR 0021): the ledger now takes goods received and their whole reversal. A reversal names the
-- entry it takes back, once, and counts at that entry's time; other entries name none.
ALTER TABLE stock_ledger DROP CONSTRAINT stock_ledger_check;
--> statement-breakpoint
ALTER TABLE stock_ledger ADD CONSTRAINT stock_ledger_check CHECK (
  quantity_milli <> 0 AND entry_type IN ('sale', 'sale_void', 'return', 'receipt', 'reversal')
  AND (entry_type = 'reversal') = (reverses_id IS NOT NULL));
--> statement-breakpoint
CREATE UNIQUE INDEX stock_ledger_reverses_key ON stock_ledger (tenant_id, reverses_id) WHERE reverses_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE goods_receipts ADD CONSTRAINT goods_receipts_check CHECK (
  status IN ('posted', 'pending_approval', 'rejected', 'reversed'));
--> statement-breakpoint
ALTER TABLE goods_receipt_lines ADD CONSTRAINT goods_receipt_lines_check CHECK (
  line_no >= 1 AND factor_milli > 0 AND quantity_milli > 0 AND base_quantity_milli > 0
  AND unit_cost_kobo >= 0 AND cost_millikobo >= 0);
--> statement-breakpoint
-- INV-03, INV-04, BR-MRT-01: goods receipts are tenant data under RLS. A receipt changes only by its decision
-- (approve or reject, INV-04) or by a whole reversal; its lines are never changed or removed.
SELECT app_private.enable_tenant_rls('goods_receipts');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('goods_receipt_lines');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON goods_receipts FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON goods_receipt_lines FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status, decided_at, decided_by, decision_note, reversed_at, reversed_by, reverse_reason)
  ON goods_receipts TO app_user;
--> statement-breakpoint
CREATE TRIGGER goods_receipts_no_delete BEFORE DELETE ON goods_receipts
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER goods_receipt_lines_append_only BEFORE UPDATE OR DELETE ON goods_receipt_lines
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER goods_receipts_no_truncate BEFORE TRUNCATE ON goods_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER goods_receipt_lines_no_truncate BEFORE TRUNCATE ON goods_receipt_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- INV-03: a storekeeper's phone downloads its station's open orders, their lines, the supplier names and its
-- receipts (the sync rules choose the columns: never costs averages, balances or bank details).
ALTER PUBLICATION powersync ADD TABLE suppliers, purchase_orders, purchase_order_lines, goods_receipts,
  goods_receipt_lines;
