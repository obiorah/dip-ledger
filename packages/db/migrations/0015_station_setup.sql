CREATE TABLE "barcodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"code" text NOT NULL,
	CONSTRAINT "barcodes_tenant_id_code_key" UNIQUE("tenant_id","code")
);
--> statement-breakpoint
CREATE TABLE "meter_resets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"nozzle_id" uuid NOT NULL,
	"old_reading" numeric(14, 2) NOT NULL,
	"old_final" numeric(14, 2) NOT NULL,
	"new_start" numeric(14, 2) NOT NULL,
	"reason" text NOT NULL,
	"photo_key" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "nozzles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"pump_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"name" text NOT NULL,
	"starting_meter" numeric(14, 2) NOT NULL,
	"meter_reading" numeric(14, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "nozzles_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id"),
	CONSTRAINT "nozzles_tenant_id_pump_id_name_key" UNIQUE("tenant_id","pump_id","name")
);
--> statement-breakpoint
CREATE TABLE "prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"unit_id" uuid,
	"station_id" uuid,
	"price_kobo" bigint NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"ended_by" uuid,
	"set_by" uuid NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prices_scope_effective_at_key" UNIQUE NULLS NOT DISTINCT("tenant_id","product_id","unit_id","station_id","effective_at")
);
--> statement-breakpoint
CREATE TABLE "product_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"starter_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "product_categories_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "product_categories_tenant_id_name_key" UNIQUE("tenant_id","name")
);
--> statement-breakpoint
CREATE TABLE "product_custom_fields" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "product_custom_fields_tenant_id_name_key" UNIQUE("tenant_id","name")
);
--> statement-breakpoint
CREATE TABLE "product_reorder_levels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"level_milli" bigint NOT NULL,
	CONSTRAINT "product_reorder_levels_key" UNIQUE("tenant_id","station_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "product_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name" text NOT NULL,
	"factor_milli" bigint NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "product_units_tenant_id_product_id_id_key" UNIQUE("tenant_id","product_id","id"),
	CONSTRAINT "product_units_tenant_id_product_id_name_key" UNIQUE("tenant_id","product_id","name")
);
--> statement-breakpoint
CREATE TABLE "product_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"size" text,
	"grade" text,
	"colour" text,
	"archived_at" timestamp with time zone,
	CONSTRAINT "product_variants_key" UNIQUE NULLS NOT DISTINCT("tenant_id","product_id","size","grade","colour")
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"unit" text NOT NULL,
	"preset_key" text,
	"category_id" uuid,
	"brand" text,
	"sku" text,
	"vat_status" text NOT NULL,
	"track_expiry" boolean DEFAULT false NOT NULL,
	"custom_fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "products_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "products_tenant_id_sku_key" UNIQUE("tenant_id","sku"),
	CONSTRAINT "products_tenant_id_preset_key_key" UNIQUE("tenant_id","preset_key")
);
--> statement-breakpoint
CREATE TABLE "pump_service_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"pump_id" uuid NOT NULL,
	"out_of_service" boolean NOT NULL,
	"reason" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"device_id" uuid
);
--> statement-breakpoint
CREATE TABLE "pumps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"name" text NOT NULL,
	"out_of_service_at" timestamp with time zone,
	"out_of_service_reason" text,
	"service_changed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "pumps_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id"),
	CONSTRAINT "pumps_tenant_id_station_id_name_key" UNIQUE("tenant_id","station_id","name")
);
--> statement-breakpoint
CREATE TABLE "tank_calibration_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"dip_mm" integer NOT NULL,
	"volume_milli" bigint NOT NULL,
	CONSTRAINT "tank_calibration_rows_key" UNIQUE("tenant_id","tank_id","dip_mm")
);
--> statement-breakpoint
CREATE TABLE "tanks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name" text NOT NULL,
	"capacity_milli" bigint NOT NULL,
	"low_level_milli" bigint,
	"low_level_percent" integer,
	"dead_stock_milli" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "tanks_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id"),
	CONSTRAINT "tanks_tenant_id_station_id_name_key" UNIQUE("tenant_id","station_id","name")
);
--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "code" text DEFAULT 'S' || upper(substr(md5(random()::text), 1, 7)) NOT NULL;--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "lga" text;--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "latitude" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "longitude" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "nmdpra_licence_no" text;--> statement-breakpoint
ALTER TABLE "barcodes" ADD CONSTRAINT "barcodes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barcodes" ADD CONSTRAINT "barcodes_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meter_resets" ADD CONSTRAINT "meter_resets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meter_resets" ADD CONSTRAINT "meter_resets_nozzle_fk" FOREIGN KEY ("tenant_id","station_id","nozzle_id") REFERENCES "public"."nozzles"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nozzles" ADD CONSTRAINT "nozzles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nozzles" ADD CONSTRAINT "nozzles_pump_fk" FOREIGN KEY ("tenant_id","station_id","pump_id") REFERENCES "public"."pumps"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nozzles" ADD CONSTRAINT "nozzles_tank_fk" FOREIGN KEY ("tenant_id","station_id","tank_id") REFERENCES "public"."tanks"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_unit_fk" FOREIGN KEY ("tenant_id","product_id","unit_id") REFERENCES "public"."product_units"("tenant_id","product_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_categories" ADD CONSTRAINT "product_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_custom_fields" ADD CONSTRAINT "product_custom_fields_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_reorder_levels" ADD CONSTRAINT "product_reorder_levels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_reorder_levels" ADD CONSTRAINT "product_reorder_levels_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_reorder_levels" ADD CONSTRAINT "product_reorder_levels_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."product_categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pump_service_events" ADD CONSTRAINT "pump_service_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pump_service_events" ADD CONSTRAINT "pump_service_events_pump_fk" FOREIGN KEY ("tenant_id","station_id","pump_id") REFERENCES "public"."pumps"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pumps" ADD CONSTRAINT "pumps_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pumps" ADD CONSTRAINT "pumps_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_calibration_rows" ADD CONSTRAINT "tank_calibration_rows_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_calibration_rows" ADD CONSTRAINT "tank_calibration_rows_tank_fk" FOREIGN KEY ("tenant_id","station_id","tank_id") REFERENCES "public"."tanks"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tanks" ADD CONSTRAINT "tanks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tanks" ADD CONSTRAINT "tanks_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tanks" ADD CONSTRAINT "tanks_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "barcodes_product_idx" ON "barcodes" USING btree ("tenant_id","product_id");--> statement-breakpoint
ALTER TABLE "stations" ADD CONSTRAINT "stations_tenant_id_code_key" UNIQUE("tenant_id","code");--> statement-breakpoint

-- Hand-written below. Reversible while the tables hold nothing to keep: drop the new tables, the trigger on
-- tenants and its function, prices_only_end, and the new columns of stations.

-- SET-01: stations from before this migration get S1, S2, ... in the order they were made. app_owner is
-- itself held to RLS by FORCE, so it is lifted for the backfills and put back in this transaction.
ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE stations NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
UPDATE stations s SET code = 'S' || n.n
  FROM (SELECT id, row_number() OVER (PARTITION BY tenant_id ORDER BY created_at, id) AS n FROM stations) n
 WHERE n.id = s.id;
--> statement-breakpoint
ALTER TABLE stations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- A station code is compared without regard to case, and is stored in capitals.
ALTER TABLE stations ADD CONSTRAINT stations_code_check CHECK (code = upper(btrim(code)) AND code <> '');
--> statement-breakpoint
ALTER TABLE stations ADD CONSTRAINT stations_gps_check CHECK (
  (latitude IS NULL) = (longitude IS NULL)
  AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180);
--> statement-breakpoint

ALTER TABLE products ADD CONSTRAINT products_kind_check CHECK (
  (kind = 'fuel' AND unit IN ('litre', 'kg', 'scm') AND category_id IS NULL)
  OR (kind = 'mart' AND preset_key IS NULL));
--> statement-breakpoint
ALTER TABLE products ADD CONSTRAINT products_vat_status_check
  CHECK (vat_status IN ('standard', 'zero_rated', 'exempt'));
--> statement-breakpoint
CREATE UNIQUE INDEX products_fuel_name_key ON products (tenant_id, lower(name)) WHERE kind = 'fuel';
--> statement-breakpoint
ALTER TABLE product_units ADD CONSTRAINT product_units_factor_check CHECK (factor_milli > 0);
--> statement-breakpoint
ALTER TABLE product_variants ADD CONSTRAINT product_variants_some_check
  CHECK (coalesce(size, grade, colour) IS NOT NULL);
--> statement-breakpoint
ALTER TABLE product_reorder_levels ADD CONSTRAINT product_reorder_levels_level_check CHECK (level_milli >= 0);
--> statement-breakpoint
ALTER TABLE tanks ADD CONSTRAINT tanks_quantities_check CHECK (
  capacity_milli > 0
  AND dead_stock_milli >= 0 AND dead_stock_milli < capacity_milli
  AND num_nonnulls(low_level_milli, low_level_percent) <= 1
  AND coalesce(low_level_milli, 0) BETWEEN 0 AND capacity_milli
  AND coalesce(low_level_percent, 1) BETWEEN 1 AND 100);
--> statement-breakpoint
ALTER TABLE tank_calibration_rows ADD CONSTRAINT tank_calibration_rows_check
  CHECK (dip_mm >= 0 AND volume_milli >= 0);
--> statement-breakpoint
ALTER TABLE pumps ADD CONSTRAINT pumps_out_of_service_check
  CHECK ((out_of_service_at IS NULL) = (out_of_service_reason IS NULL));
--> statement-breakpoint
ALTER TABLE pump_service_events ADD CONSTRAINT pump_service_events_reason_check
  CHECK (NOT out_of_service OR btrim(coalesce(reason, '')) <> '');
--> statement-breakpoint
ALTER TABLE nozzles ADD CONSTRAINT nozzles_meter_check CHECK (starting_meter >= 0 AND meter_reading >= 0);
--> statement-breakpoint
ALTER TABLE meter_resets ADD CONSTRAINT meter_resets_check
  CHECK (old_final >= old_reading AND new_start >= 0 AND btrim(reason) <> '');
--> statement-breakpoint
-- CTO decision, 19 Dec 2026: only a station price may have an end.
ALTER TABLE prices ADD CONSTRAINT prices_check CHECK (
  price_kobo > 0 AND (ends_at IS NULL OR (station_id IS NOT NULL AND ends_at > effective_at)));
--> statement-breakpoint

-- SET-02: every new tenant starts with the four fuel products. Fuel is VAT-exempt (PRD assumption A5).
CREATE FUNCTION app_private.add_preset_products() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  INSERT INTO public.products (tenant_id, kind, name, unit, preset_key, vat_status)
  VALUES (NEW.id, 'fuel', 'PMS (petrol)', 'litre', 'PMS', 'exempt'),
         (NEW.id, 'fuel', 'AGO (diesel)', 'litre', 'AGO', 'exempt'),
         (NEW.id, 'fuel', 'DPK (kerosene)', 'litre', 'DPK', 'exempt'),
         (NEW.id, 'fuel', 'LPG (cooking gas)', 'kg', 'LPG', 'exempt');
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER tenants_add_preset_products AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION app_private.add_preset_products();
--> statement-breakpoint
INSERT INTO products (tenant_id, kind, name, unit, preset_key, vat_status)
SELECT t.id, 'fuel', p.name, p.unit, p.key, 'exempt'
  FROM tenants t
 CROSS JOIN (VALUES ('PMS (petrol)', 'litre', 'PMS'), ('AGO (diesel)', 'litre', 'AGO'),
                    ('DPK (kerosene)', 'litre', 'DPK'), ('LPG (cooking gas)', 'kg', 'LPG')) AS p(name, unit, key);
--> statement-breakpoint
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

SELECT app_private.enable_tenant_rls('products');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('product_categories');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('product_custom_fields');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('product_units');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('product_variants');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('barcodes');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('product_reorder_levels');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('tanks');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('tank_calibration_rows');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('pumps');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('pump_service_events');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('nozzles');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('meter_resets');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('prices');
--> statement-breakpoint

-- Facts about what happened are append-only (ARCHITECTURE rule 6).
REVOKE UPDATE, DELETE, TRUNCATE ON meter_resets, pump_service_events, prices FROM app_user;
--> statement-breakpoint
CREATE TRIGGER meter_resets_append_only BEFORE UPDATE OR DELETE ON meter_resets
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER meter_resets_no_truncate BEFORE TRUNCATE ON meter_resets
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER pump_service_events_append_only BEFORE UPDATE OR DELETE ON pump_service_events
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER pump_service_events_no_truncate BEFORE TRUNCATE ON pump_service_events
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint

-- SET-12: a price is never edited or removed. The one thing that may change is the end of a station
-- price that has not ended yet ("Return to company price").
GRANT UPDATE (ends_at, ended_by) ON prices TO app_user;
--> statement-breakpoint
CREATE FUNCTION app_private.prices_only_end() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF (to_jsonb(NEW) - 'ends_at' - 'ended_by') IS DISTINCT FROM (to_jsonb(OLD) - 'ends_at' - 'ended_by')
     OR NEW.ends_at IS NULL OR OLD.ends_at <= now() THEN
    RAISE EXCEPTION 'prices are append-only: only a station price still in force can be given an end'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER prices_only_end BEFORE UPDATE ON prices
  FOR EACH ROW EXECUTE FUNCTION app_private.prices_only_end();
--> statement-breakpoint
CREATE TRIGGER prices_no_delete BEFORE DELETE ON prices
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER prices_no_truncate BEFORE TRUNCATE ON prices
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint

-- DEV-08: what devices download; infra/powersync/sync-config.yaml says which rows.
ALTER PUBLICATION powersync ADD TABLE products, product_units, product_variants, barcodes, product_categories,
  product_reorder_levels, tanks, tank_calibration_rows, pumps, nozzles, prices;
