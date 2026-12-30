CREATE TABLE "stock_transfer_arrival_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"arrival_id" uuid NOT NULL,
	"transfer_line_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"received_milli" bigint NOT NULL,
	CONSTRAINT "stock_transfer_arrival_lines_line_key" UNIQUE("tenant_id","transfer_line_id")
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_arrivals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"note" text,
	"arrived_at" timestamp with time zone NOT NULL,
	"received_by" uuid NOT NULL,
	"trading_day" date NOT NULL,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfer_arrivals_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_transfer_arrivals_transfer_key" UNIQUE("tenant_id","transfer_id")
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity_milli" bigint NOT NULL,
	CONSTRAINT "stock_transfer_lines_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_transfer_lines_transfer_line_no_key" UNIQUE("tenant_id","transfer_id","line_no"),
	CONSTRAINT "stock_transfer_lines_transfer_product_key" UNIQUE("tenant_id","transfer_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "stock_transfers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"to_station_id" uuid NOT NULL,
	"status" text NOT NULL,
	"note" text,
	"sent_at" timestamp with time zone NOT NULL,
	"sent_by" uuid NOT NULL,
	"trading_day" date NOT NULL,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfers_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_transfers_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
ALTER TABLE "stock_transfer_arrival_lines" ADD CONSTRAINT "stock_transfer_arrival_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_arrival_lines" ADD CONSTRAINT "stock_transfer_arrival_lines_arrival_fk" FOREIGN KEY ("tenant_id","arrival_id") REFERENCES "public"."stock_transfer_arrivals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_arrival_lines" ADD CONSTRAINT "stock_transfer_arrival_lines_line_fk" FOREIGN KEY ("tenant_id","transfer_line_id") REFERENCES "public"."stock_transfer_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_arrival_lines" ADD CONSTRAINT "stock_transfer_arrival_lines_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_arrivals" ADD CONSTRAINT "stock_transfer_arrivals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_arrivals" ADD CONSTRAINT "stock_transfer_arrivals_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_arrivals" ADD CONSTRAINT "stock_transfer_arrivals_transfer_fk" FOREIGN KEY ("tenant_id","transfer_id") REFERENCES "public"."stock_transfers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_transfer_fk" FOREIGN KEY ("tenant_id","station_id","transfer_id") REFERENCES "public"."stock_transfers"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_station_fk" FOREIGN KEY ("tenant_id","to_station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_transfers_station_status_idx" ON "stock_transfers" USING btree ("tenant_id","station_id","status");--> statement-breakpoint
CREATE INDEX "stock_transfers_to_station_status_idx" ON "stock_transfers" USING btree ("tenant_id","to_station_id","status");--> statement-breakpoint
-- INV-10: transfers between stations. Sending adds a 'transfer_out' entry per line at the sender (negative,
-- dated when it left); the arrival adds a 'transfer_in' per arrival line at the receiver (positive, dated
-- when it arrived, and counted no earlier than the sending). One-way, like every migration here. To undo by
-- hand: drop the triggers and the four tables, and restore the 0042 stock_ledger_check.
ALTER TABLE stock_ledger DROP CONSTRAINT stock_ledger_check;
--> statement-breakpoint
ALTER TABLE stock_ledger ADD CONSTRAINT stock_ledger_check CHECK (
  quantity_milli <> 0
  AND entry_type IN ('sale', 'sale_void', 'return', 'receipt', 'reversal', 'opening', 'count', 'count_correction', 'write_off', 'transfer_out', 'transfer_in')
  AND (entry_type = 'reversal') = (reverses_id IS NOT NULL)
  AND (entry_type IN ('opening', 'count', 'count_correction')) = (count_line_id IS NOT NULL)
  AND (entry_type <> 'write_off' OR quantity_milli < 0)
  AND (entry_type <> 'transfer_out' OR quantity_milli < 0)
  AND (entry_type <> 'transfer_in' OR quantity_milli > 0));
--> statement-breakpoint
ALTER TABLE stock_transfers ADD CONSTRAINT stock_transfers_check CHECK (
  status IN ('sent', 'received', 'received_with_differences')
  AND station_id <> to_station_id);
--> statement-breakpoint
ALTER TABLE stock_transfer_lines ADD CONSTRAINT stock_transfer_lines_check CHECK (
  quantity_milli > 0 AND line_no > 0);
--> statement-breakpoint
ALTER TABLE stock_transfer_arrival_lines ADD CONSTRAINT stock_transfer_arrival_lines_check CHECK (
  received_milli >= 0);
--> statement-breakpoint
-- Tenant data under RLS. Lines and arrivals are never changed; a transfer changes only its status, once, on
-- arrival.
SELECT app_private.enable_tenant_rls('stock_transfers');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_transfer_lines');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_transfer_arrivals');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_transfer_arrival_lines');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_transfers FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_transfer_lines FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_transfer_arrivals FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_transfer_arrival_lines FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status) ON stock_transfers TO app_user;
--> statement-breakpoint
CREATE TRIGGER stock_transfers_no_delete BEFORE DELETE ON stock_transfers
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfer_lines_append_only BEFORE UPDATE OR DELETE ON stock_transfer_lines
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfer_arrivals_append_only BEFORE UPDATE OR DELETE ON stock_transfer_arrivals
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfer_arrival_lines_append_only BEFORE UPDATE OR DELETE ON stock_transfer_arrival_lines
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfers_no_truncate BEFORE TRUNCATE ON stock_transfers
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfer_lines_no_truncate BEFORE TRUNCATE ON stock_transfer_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfer_arrivals_no_truncate BEFORE TRUNCATE ON stock_transfer_arrivals
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfer_arrival_lines_no_truncate BEFORE TRUNCATE ON stock_transfer_arrival_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- INV-10: the phones of both stations see goods on the way, and send and receive offline.
ALTER PUBLICATION powersync ADD TABLE stock_transfers, stock_transfer_lines;
