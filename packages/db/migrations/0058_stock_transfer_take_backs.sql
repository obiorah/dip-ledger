CREATE TABLE "stock_transfer_take_backs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"taken_back_at" timestamp with time zone NOT NULL,
	"taken_back_by" uuid NOT NULL,
	"trading_day" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfer_take_backs_transfer_key" UNIQUE("tenant_id","transfer_id")
);
--> statement-breakpoint
ALTER TABLE "stock_transfer_take_backs" ADD CONSTRAINT "stock_transfer_take_backs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_take_backs" ADD CONSTRAINT "stock_transfer_take_backs_transfer_fk" FOREIGN KEY ("tenant_id","station_id","transfer_id") REFERENCES "public"."stock_transfers"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- INV-10 (CTO, 1 Jan 2027): a transfer sent by mistake is taken back by its sender while on the way. The
-- goods come back to the sender as a 'transfer_back' entry per line (positive, dated when taken back, at
-- the cost they left with), and the transfer's status becomes 'taken_back'. One-way, like every migration
-- here. To undo by hand: drop the table and its triggers, and restore the 0044 checks.
ALTER TABLE stock_ledger DROP CONSTRAINT stock_ledger_check;
--> statement-breakpoint
ALTER TABLE stock_ledger ADD CONSTRAINT stock_ledger_check CHECK (
  quantity_milli <> 0
  AND entry_type IN ('sale', 'sale_void', 'return', 'receipt', 'reversal', 'opening', 'count', 'count_correction', 'write_off', 'transfer_out', 'transfer_in', 'transfer_back')
  AND (entry_type = 'reversal') = (reverses_id IS NOT NULL)
  AND (entry_type IN ('opening', 'count', 'count_correction')) = (count_line_id IS NOT NULL)
  AND (entry_type <> 'write_off' OR quantity_milli < 0)
  AND (entry_type <> 'transfer_out' OR quantity_milli < 0)
  AND (entry_type <> 'transfer_in' OR quantity_milli > 0)
  AND (entry_type <> 'transfer_back' OR quantity_milli > 0));
--> statement-breakpoint
ALTER TABLE stock_transfers DROP CONSTRAINT stock_transfers_check;
--> statement-breakpoint
ALTER TABLE stock_transfers ADD CONSTRAINT stock_transfers_check CHECK (
  status IN ('sent', 'received', 'received_with_differences', 'taken_back')
  AND station_id <> to_station_id);
--> statement-breakpoint
ALTER TABLE stock_transfer_take_backs ADD CONSTRAINT stock_transfer_take_backs_check CHECK (
  length(btrim(reason)) > 0);
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_transfer_take_backs');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON stock_transfer_take_backs FROM app_user;
--> statement-breakpoint
CREATE TRIGGER stock_transfer_take_backs_append_only BEFORE UPDATE OR DELETE ON stock_transfer_take_backs
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfer_take_backs_no_truncate BEFORE TRUNCATE ON stock_transfer_take_backs
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
