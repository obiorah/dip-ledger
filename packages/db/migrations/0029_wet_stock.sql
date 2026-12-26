CREATE TABLE "deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"depot" text NOT NULL,
	"supplier" text NOT NULL,
	"waybill_no" text NOT NULL,
	"truck_no" text NOT NULL,
	"driver_name" text NOT NULL,
	"seal_numbers" text,
	"waybill_milli" bigint NOT NULL,
	"received_milli" bigint NOT NULL,
	"short_milli" bigint NOT NULL,
	"claim_note" text,
	"discharge_started_at" timestamp with time zone NOT NULL,
	"discharge_ended_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"off_device_at" timestamp with time zone,
	CONSTRAINT "deliveries_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
CREATE TABLE "delivery_claim_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"status" text NOT NULL,
	"amount_kobo" bigint,
	"note" text NOT NULL,
	"decided_by" uuid NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_claim_events_claim_key" UNIQUE("tenant_id","claim_id")
);
--> statement-breakpoint
CREATE TABLE "delivery_claims" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"short_milli" bigint NOT NULL,
	"note" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "delivery_claims_delivery_key" UNIQUE("tenant_id","delivery_id"),
	CONSTRAINT "delivery_claims_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "delivery_costs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"product_cost_per_unit_kobo" bigint NOT NULL,
	"freight_kobo" bigint NOT NULL,
	"other_costs_kobo" bigint NOT NULL,
	"note" text,
	"entered_by" uuid NOT NULL,
	"entered_at" timestamp with time zone NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "delivery_meter_readings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"nozzle_id" uuid NOT NULL,
	"before_meter" numeric(14, 2) NOT NULL,
	"after_meter" numeric(14, 2) NOT NULL,
	CONSTRAINT "delivery_meter_readings_nozzle_key" UNIQUE("tenant_id","delivery_id","nozzle_id")
);
--> statement-breakpoint
CREATE TABLE "delivery_tanks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"before_dip_id" uuid NOT NULL,
	"after_dip_id" uuid NOT NULL,
	"nothing_sold" boolean NOT NULL,
	"sold_during_milli" bigint NOT NULL,
	"received_milli" bigint NOT NULL,
	CONSTRAINT "delivery_tanks_tank_key" UNIQUE("tenant_id","delivery_id","tank_id"),
	CONSTRAINT "delivery_tanks_tenant_id_station_id_delivery_id_tank_id_key" UNIQUE("tenant_id","station_id","delivery_id","tank_id")
);
--> statement-breakpoint
CREATE TABLE "dips" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"dip_mm" integer NOT NULL,
	"water_mm" integer,
	"volume_milli" bigint NOT NULL,
	"dipped_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"off_device_at" timestamp with time zone,
	CONSTRAINT "dips_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
CREATE TABLE "tank_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"entry_type" text NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"trading_day" date NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"closing_version" integer,
	"reverses_id" uuid,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tank_ledger_source_key" UNIQUE("tenant_id","source_type","source_id","tank_id","entry_type"),
	CONSTRAINT "tank_ledger_reverses_key" UNIQUE("tenant_id","reverses_id"),
	CONSTRAINT "tank_ledger_tenant_id_tank_id_id_key" UNIQUE("tenant_id","tank_id","id")
);
--> statement-breakpoint
CREATE TABLE "tank_transfer_arrivals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"before_dip_id" uuid NOT NULL,
	"after_dip_id" uuid NOT NULL,
	"received_milli" bigint NOT NULL,
	"arrived_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tank_transfer_arrivals_transfer_key" UNIQUE("tenant_id","transfer_id")
);
--> statement-breakpoint
CREATE TABLE "tank_transfers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"from_tank_id" uuid NOT NULL,
	"to_station_id" uuid NOT NULL,
	"to_tank_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"before_dip_id" uuid NOT NULL,
	"after_dip_id" uuid NOT NULL,
	"sent_milli" bigint NOT NULL,
	"truck_no" text,
	"driver_name" text,
	"sent_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"off_device_at" timestamp with time zone,
	CONSTRAINT "tank_transfers_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "wetstock_tolerances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"station_id" uuid,
	"tank_id" uuid,
	"tolerance_bp" integer NOT NULL,
	"set_by" uuid NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_claim_events" ADD CONSTRAINT "delivery_claim_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_claim_events" ADD CONSTRAINT "delivery_claim_events_claim_fk" FOREIGN KEY ("tenant_id","claim_id") REFERENCES "public"."delivery_claims"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_claims" ADD CONSTRAINT "delivery_claims_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_claims" ADD CONSTRAINT "delivery_claims_delivery_fk" FOREIGN KEY ("tenant_id","station_id","delivery_id") REFERENCES "public"."deliveries"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_costs" ADD CONSTRAINT "delivery_costs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_costs" ADD CONSTRAINT "delivery_costs_delivery_fk" FOREIGN KEY ("tenant_id","station_id","delivery_id") REFERENCES "public"."deliveries"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_meter_readings" ADD CONSTRAINT "delivery_meter_readings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_meter_readings" ADD CONSTRAINT "delivery_meter_readings_tank_fk" FOREIGN KEY ("tenant_id","station_id","delivery_id","tank_id") REFERENCES "public"."delivery_tanks"("tenant_id","station_id","delivery_id","tank_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_meter_readings" ADD CONSTRAINT "delivery_meter_readings_nozzle_fk" FOREIGN KEY ("tenant_id","station_id","nozzle_id") REFERENCES "public"."nozzles"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_tanks" ADD CONSTRAINT "delivery_tanks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_tanks" ADD CONSTRAINT "delivery_tanks_delivery_fk" FOREIGN KEY ("tenant_id","station_id","delivery_id") REFERENCES "public"."deliveries"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_tanks" ADD CONSTRAINT "delivery_tanks_tank_fk" FOREIGN KEY ("tenant_id","station_id","tank_id") REFERENCES "public"."tanks"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_tanks" ADD CONSTRAINT "delivery_tanks_before_dip_fk" FOREIGN KEY ("tenant_id","station_id","before_dip_id") REFERENCES "public"."dips"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_tanks" ADD CONSTRAINT "delivery_tanks_after_dip_fk" FOREIGN KEY ("tenant_id","station_id","after_dip_id") REFERENCES "public"."dips"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dips" ADD CONSTRAINT "dips_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dips" ADD CONSTRAINT "dips_tank_fk" FOREIGN KEY ("tenant_id","station_id","tank_id") REFERENCES "public"."tanks"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_ledger" ADD CONSTRAINT "tank_ledger_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_ledger" ADD CONSTRAINT "tank_ledger_tank_fk" FOREIGN KEY ("tenant_id","station_id","tank_id") REFERENCES "public"."tanks"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_ledger" ADD CONSTRAINT "tank_ledger_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_ledger" ADD CONSTRAINT "tank_ledger_reverses_fk" FOREIGN KEY ("tenant_id","tank_id","reverses_id") REFERENCES "public"."tank_ledger"("tenant_id","tank_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfer_arrivals" ADD CONSTRAINT "tank_transfer_arrivals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfer_arrivals" ADD CONSTRAINT "tank_transfer_arrivals_transfer_fk" FOREIGN KEY ("tenant_id","transfer_id") REFERENCES "public"."tank_transfers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfer_arrivals" ADD CONSTRAINT "tank_transfer_arrivals_before_dip_fk" FOREIGN KEY ("tenant_id","station_id","before_dip_id") REFERENCES "public"."dips"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfer_arrivals" ADD CONSTRAINT "tank_transfer_arrivals_after_dip_fk" FOREIGN KEY ("tenant_id","station_id","after_dip_id") REFERENCES "public"."dips"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfers" ADD CONSTRAINT "tank_transfers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfers" ADD CONSTRAINT "tank_transfers_from_tank_fk" FOREIGN KEY ("tenant_id","station_id","from_tank_id") REFERENCES "public"."tanks"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfers" ADD CONSTRAINT "tank_transfers_to_tank_fk" FOREIGN KEY ("tenant_id","to_station_id","to_tank_id") REFERENCES "public"."tanks"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfers" ADD CONSTRAINT "tank_transfers_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfers" ADD CONSTRAINT "tank_transfers_before_dip_fk" FOREIGN KEY ("tenant_id","station_id","before_dip_id") REFERENCES "public"."dips"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_transfers" ADD CONSTRAINT "tank_transfers_after_dip_fk" FOREIGN KEY ("tenant_id","station_id","after_dip_id") REFERENCES "public"."dips"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wetstock_tolerances" ADD CONSTRAINT "wetstock_tolerances_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wetstock_tolerances" ADD CONSTRAINT "wetstock_tolerances_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wetstock_tolerances" ADD CONSTRAINT "wetstock_tolerances_tank_fk" FOREIGN KEY ("tenant_id","station_id","tank_id") REFERENCES "public"."tanks"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deliveries_station_day_idx" ON "deliveries" USING btree ("tenant_id","station_id","trading_day");--> statement-breakpoint
CREATE INDEX "delivery_costs_delivery_idx" ON "delivery_costs" USING btree ("tenant_id","delivery_id");--> statement-breakpoint
CREATE INDEX "dips_tank_day_idx" ON "dips" USING btree ("tenant_id","tank_id","trading_day");--> statement-breakpoint
CREATE INDEX "tank_ledger_tank_day_idx" ON "tank_ledger" USING btree ("tenant_id","tank_id","trading_day");--> statement-breakpoint
CREATE INDEX "wetstock_tolerances_product_idx" ON "wetstock_tolerances" USING btree ("tenant_id","product_id");
--> statement-breakpoint
-- Hand-written below (P1.4 wet stock). Reversible: drop the eleven tables, which also leaves the publication.
ALTER TABLE dips ADD CONSTRAINT dips_check CHECK (
  purpose IN ('opening', 'closing', 'check', 'delivery_before', 'delivery_after', 'transfer_before', 'transfer_after')
  AND dip_mm >= 0 AND (water_mm IS NULL OR water_mm >= 0) AND volume_milli >= 0);
--> statement-breakpoint
ALTER TABLE deliveries ADD CONSTRAINT deliveries_check CHECK (
  btrim(depot) <> '' AND btrim(supplier) <> '' AND btrim(waybill_no) <> '' AND btrim(truck_no) <> ''
  AND btrim(driver_name) <> '' AND waybill_milli > 0 AND received_milli >= 0
  AND short_milli = waybill_milli - received_milli AND discharge_ended_at >= discharge_started_at);
--> statement-breakpoint
ALTER TABLE delivery_tanks ADD CONSTRAINT delivery_tanks_check CHECK (
  sold_during_milli >= 0 AND (NOT nothing_sold OR sold_during_milli = 0) AND before_dip_id <> after_dip_id);
--> statement-breakpoint
ALTER TABLE delivery_meter_readings ADD CONSTRAINT delivery_meter_readings_check CHECK (
  before_meter >= 0 AND after_meter >= before_meter);
--> statement-breakpoint
ALTER TABLE delivery_costs ADD CONSTRAINT delivery_costs_check CHECK (
  product_cost_per_unit_kobo >= 0 AND freight_kobo >= 0 AND other_costs_kobo >= 0);
--> statement-breakpoint
ALTER TABLE delivery_claims ADD CONSTRAINT delivery_claims_check CHECK (short_milli > 0 AND btrim(note) <> '');
--> statement-breakpoint
ALTER TABLE delivery_claim_events ADD CONSTRAINT delivery_claim_events_check CHECK (
  status IN ('settled', 'written_off') AND btrim(note) <> ''
  AND (amount_kobo IS NULL OR (status = 'settled' AND amount_kobo >= 0)));
--> statement-breakpoint
ALTER TABLE tank_transfers ADD CONSTRAINT tank_transfers_check CHECK (
  sent_milli > 0 AND from_tank_id <> to_tank_id AND before_dip_id <> after_dip_id);
--> statement-breakpoint
ALTER TABLE tank_transfer_arrivals ADD CONSTRAINT tank_transfer_arrivals_check CHECK (
  received_milli >= 0 AND before_dip_id <> after_dip_id);
--> statement-breakpoint
ALTER TABLE tank_ledger ADD CONSTRAINT tank_ledger_check CHECK (
  entry_type IN ('sale', 'delivery', 'transfer_out', 'transfer_in', 'reversal')
  AND source_type IN ('shift_closing', 'shift_reopening', 'delivery', 'transfer', 'transfer_arrival')
  AND (entry_type = 'reversal') = (reverses_id IS NOT NULL)
  AND (entry_type <> 'sale' OR closing_version IS NOT NULL));
--> statement-breakpoint
ALTER TABLE wetstock_tolerances ADD CONSTRAINT wetstock_tolerances_check CHECK (
  tolerance_bp BETWEEN 0 AND 10000 AND (station_id IS NULL) = (tank_id IS NULL));
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('dips');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('deliveries');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('delivery_tanks');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('delivery_meter_readings');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('delivery_costs');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('delivery_claims');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('delivery_claim_events');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('tank_transfers');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('tank_transfer_arrivals');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('tank_ledger');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('wetstock_tolerances');
--> statement-breakpoint
-- Hard rule 4: dips, deliveries, costs, claims, transfers, the tank ledger and tolerances never change once
-- written. `off_device_at` only says whether devices still download a row.
REVOKE UPDATE, DELETE, TRUNCATE ON dips, deliveries, delivery_tanks, delivery_meter_readings, delivery_costs,
  delivery_claims, delivery_claim_events, tank_transfers, tank_transfer_arrivals, tank_ledger, wetstock_tolerances
  FROM app_user;
--> statement-breakpoint
GRANT UPDATE (off_device_at) ON dips, deliveries, tank_transfers TO app_user;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['delivery_tanks', 'delivery_meter_readings', 'delivery_costs', 'delivery_claims',
    'delivery_claim_events', 'tank_transfer_arrivals', 'tank_ledger', 'wetstock_tolerances']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change()', t || '_append_only', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['dips', 'deliveries', 'tank_transfers']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change()', t || '_no_delete', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['dips', 'deliveries', 'delivery_tanks', 'delivery_meter_readings', 'delivery_costs',
    'delivery_claims', 'delivery_claim_events', 'tank_transfers', 'tank_transfer_arrivals', 'tank_ledger',
    'wetstock_tolerances']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change()', t || '_no_truncate', t);
  END LOOP;
END $$;
--> statement-breakpoint
-- WET-01, WET-03, WET-13: devices download the station's dips, deliveries and transfers until `off_device_at`.
-- Costs, claims, the ledger and tolerances stay on the server: the device's figures are previews.
ALTER PUBLICATION powersync ADD TABLE dips, deliveries, delivery_tanks, delivery_meter_readings, tank_transfers,
  tank_transfer_arrivals;
