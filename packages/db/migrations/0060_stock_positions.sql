CREATE TABLE "stock_entry_positions" (
	"entry_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"counts_at" timestamp with time zone NOT NULL,
	"tie_rank" smallint NOT NULL,
	"on_hand_milli" bigint NOT NULL,
	"average_millikobo" bigint,
	"unit_cost_millikobo" bigint,
	"happened" boolean NOT NULL,
	"value_kobo" bigint,
	"revalued_kobo" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_positions" (
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"on_hand_milli" bigint DEFAULT 0 NOT NULL,
	"average_millikobo" bigint,
	"last_entry_id" uuid,
	"last_counts_at" timestamp with time zone,
	"stale" boolean DEFAULT true NOT NULL,
	CONSTRAINT "stock_positions_pkey" PRIMARY KEY("tenant_id","product_id","station_id")
);
--> statement-breakpoint
ALTER TABLE "stock_entry_positions" ADD CONSTRAINT "stock_entry_positions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_entry_positions" ADD CONSTRAINT "stock_entry_positions_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_entry_positions" ADD CONSTRAINT "stock_entry_positions_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_positions" ADD CONSTRAINT "stock_positions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_positions" ADD CONSTRAINT "stock_positions_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_positions" ADD CONSTRAINT "stock_positions_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_entry_positions_item_idx" ON "stock_entry_positions" USING btree ("tenant_id","station_id","product_id","counts_at","tie_rank","entry_id");--> statement-breakpoint
CREATE INDEX "stock_positions_station_idx" ON "stock_positions" USING btree ("tenant_id","station_id");--> statement-breakpoint
CREATE INDEX "stock_positions_stale_idx" ON "stock_positions" USING btree ("tenant_id","station_id") WHERE "stock_positions"."stale";--> statement-breakpoint
-- Hand-written below (ADR 0023). To undo by hand: drop the trigger on stock_ledger and its function, and the
-- two tables. Nothing is lost: both are worked out from stock_ledger.
--
-- Every new ledger entry marks its item stale; the code that posts works the entry in and clears the mark in
-- the same transaction. So an entry that reaches the ledger any other way (an older API during a deploy, a
-- hand-made row) is found and worked in by whoever reads the item next, and is never silently missing.
CREATE FUNCTION app_private.stock_positions_mark_stale() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  INSERT INTO public.stock_positions AS p (tenant_id, station_id, product_id, stale)
  SELECT DISTINCT tenant_id, station_id, product_id, true FROM added
   ORDER BY tenant_id, product_id, station_id
  ON CONFLICT (tenant_id, product_id, station_id) DO UPDATE SET stale = true WHERE NOT p.stale;
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER stock_ledger_mark_stale AFTER INSERT ON stock_ledger
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.stock_positions_mark_stale();
--> statement-breakpoint
-- What is in the ledger already is worked in the first time each item is read or posted to. app_owner is
-- itself held to RLS by FORCE, so it is lifted for this and put back in this transaction.
ALTER TABLE stock_ledger NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO stock_positions (tenant_id, station_id, product_id)
SELECT DISTINCT tenant_id, station_id, product_id FROM stock_ledger;
--> statement-breakpoint
ALTER TABLE stock_ledger FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_positions');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_entry_positions');
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON stock_positions, stock_entry_positions FROM app_user;
