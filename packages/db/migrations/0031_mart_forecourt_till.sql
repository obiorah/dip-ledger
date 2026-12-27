DROP INDEX "till_sessions_one_open_key";--> statement-breakpoint
ALTER TABLE "shift_declarations" ADD COLUMN "mart_cash_kobo" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "till_sessions" ADD COLUMN "shift_id" uuid;--> statement-breakpoint
ALTER TABLE "till_sessions" ADD CONSTRAINT "till_sessions_shift_fk" FOREIGN KEY ("tenant_id","station_id","shift_id") REFERENCES "public"."shifts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "till_sessions_shift_key" ON "till_sessions" USING btree ("tenant_id","shift_id") WHERE "till_sessions"."shift_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "till_sessions_one_open_key" ON "till_sessions" USING btree ("tenant_id","cashier_id","device_id") WHERE "till_sessions"."status" <> 'closed' AND "till_sessions"."shift_id" IS NULL;--> statement-breakpoint
-- POS-12, BR-SHF-06: the cash of the attendant's forecourt mart sales is expected on its own line.
ALTER TABLE shift_declarations DROP CONSTRAINT shift_declarations_check;
--> statement-breakpoint
ALTER TABLE shift_declarations ADD CONSTRAINT shift_declarations_check CHECK (
  attempt >= 1 AND card_kobo >= 0 AND transfer_kobo >= 0 AND declared_cash_kobo >= 0
  AND mart_cash_kobo >= 0
  AND expected_cash_kobo = expected_sales_kobo - card_kobo - transfer_kobo + mart_cash_kobo
  AND variance_kobo = declared_cash_kobo - expected_cash_kobo
  AND band IN ('automatic', 'manager', 'owner'));
