-- P1.3: shifts, their nozzles, fuel sales and voids (SHF-01 to SHF-06), and a station's recording mode (BR-SHF-11).
-- Reversible while no shift has been recorded: drop the triggers role_assignments_attendants and memberships_attendants
-- with their three functions, then the five tables (which leaves the publication), then stations.recording_mode.
CREATE TABLE "fuel_sale_voids" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"created_by" uuid NOT NULL,
	"approved_by" uuid,
	"voided_at" timestamp with time zone NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fuel_sale_voids_sale_key" UNIQUE("tenant_id","sale_id")
);
--> statement-breakpoint
CREATE TABLE "fuel_sales" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"nozzle_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"entered_as" text NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"unit_price_kobo" bigint NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"price_in_force_kobo" bigint,
	"method" text NOT NULL,
	"reference" text,
	"out_of_service" boolean DEFAULT false NOT NULL,
	"sold_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fuel_sales_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
CREATE TABLE "shift_nozzles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"nozzle_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"opening_meter" numeric(14, 2) NOT NULL,
	"previous_meter" numeric(14, 2) NOT NULL,
	"mismatch_reason" text,
	"mismatch_note" text,
	"released_at" timestamp with time zone,
	CONSTRAINT "shift_nozzles_shift_nozzle_key" UNIQUE("tenant_id","station_id","shift_id","nozzle_id")
);
--> statement-breakpoint
CREATE TABLE "shifts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"attendant_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shifts_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
CREATE TABLE "station_attendants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "station_attendants_key" UNIQUE("tenant_id","station_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "recording_mode" text DEFAULT 'per_transaction' NOT NULL;--> statement-breakpoint
ALTER TABLE "fuel_sale_voids" ADD CONSTRAINT "fuel_sale_voids_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_sale_voids" ADD CONSTRAINT "fuel_sale_voids_sale_fk" FOREIGN KEY ("tenant_id","station_id","sale_id") REFERENCES "public"."fuel_sales"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_sale_voids" ADD CONSTRAINT "fuel_sale_voids_shift_fk" FOREIGN KEY ("tenant_id","station_id","shift_id") REFERENCES "public"."shifts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_sales" ADD CONSTRAINT "fuel_sales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_sales" ADD CONSTRAINT "fuel_sales_shift_nozzle_fk" FOREIGN KEY ("tenant_id","station_id","shift_id","nozzle_id") REFERENCES "public"."shift_nozzles"("tenant_id","station_id","shift_id","nozzle_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_sales" ADD CONSTRAINT "fuel_sales_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_nozzles" ADD CONSTRAINT "shift_nozzles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_nozzles" ADD CONSTRAINT "shift_nozzles_shift_fk" FOREIGN KEY ("tenant_id","station_id","shift_id") REFERENCES "public"."shifts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_nozzles" ADD CONSTRAINT "shift_nozzles_nozzle_fk" FOREIGN KEY ("tenant_id","station_id","nozzle_id") REFERENCES "public"."nozzles"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_nozzles" ADD CONSTRAINT "shift_nozzles_tank_fk" FOREIGN KEY ("tenant_id","station_id","tank_id") REFERENCES "public"."tanks"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_nozzles" ADD CONSTRAINT "shift_nozzles_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_attendant_fk" FOREIGN KEY ("tenant_id","attendant_id") REFERENCES "public"."memberships"("tenant_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "station_attendants" ADD CONSTRAINT "station_attendants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "station_attendants" ADD CONSTRAINT "station_attendants_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "station_attendants" ADD CONSTRAINT "station_attendants_membership_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."memberships"("tenant_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fuel_sales_shift_idx" ON "fuel_sales" USING btree ("tenant_id","shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shift_nozzles_open_key" ON "shift_nozzles" USING btree ("tenant_id","nozzle_id") WHERE "shift_nozzles"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "shifts_station_day_idx" ON "shifts" USING btree ("tenant_id","station_id","trading_day");
--> statement-breakpoint

ALTER TABLE stations ADD CONSTRAINT stations_recording_mode_check
  CHECK (recording_mode IN ('per_transaction', 'totals'));
--> statement-breakpoint
ALTER TABLE shifts ADD CONSTRAINT shifts_check CHECK (
  mode IN ('per_transaction', 'totals') AND status IN ('open', 'pending_approval', 'closed'));
--> statement-breakpoint
-- BR-SHF-03: the meter is stored as read; NFR-22: the reason for a difference is a code, the note is optional.
ALTER TABLE shift_nozzles ADD CONSTRAINT shift_nozzles_check CHECK (
  opening_meter >= 0 AND previous_meter >= 0
  AND (mismatch_reason IS NOT NULL OR mismatch_note IS NULL));
--> statement-breakpoint
-- SHF-05: 'account' is a valid method, but nothing offers it until customer accounts (Phase 2).
ALTER TABLE fuel_sales ADD CONSTRAINT fuel_sales_check CHECK (
  quantity_milli > 0 AND unit_price_kobo > 0 AND amount_kobo > 0
  AND entered_as IN ('litres', 'naira') AND method IN ('cash', 'card', 'transfer', 'account'));
--> statement-breakpoint
-- The names of each station's active pump attendants, for its devices (SHF-01).
-- One function that both triggers call directly: app_user has no access to the app_private schema, so a
-- trigger function cannot call another one there. It runs as app_user, with row-level security in force.
CREATE FUNCTION app_private.refresh_station_attendants() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_membership uuid;
BEGIN
  IF TG_TABLE_NAME = 'memberships' THEN
    v_membership := NEW.id;
  ELSE
    v_membership := NEW.membership_id;
  END IF;
  DELETE FROM public.station_attendants a USING public.memberships m
   WHERE m.tenant_id = NEW.tenant_id AND m.id = v_membership
     AND a.tenant_id = m.tenant_id AND a.user_id = m.user_id
     AND (m.deactivated_at IS NOT NULL OR NOT EXISTS (
       SELECT 1 FROM public.role_assignments r
        WHERE r.tenant_id = m.tenant_id AND r.membership_id = m.id AND r.station_id = a.station_id
          AND r.role = 'pump_attendant' AND r.revoked_at IS NULL));
  INSERT INTO public.station_attendants (tenant_id, station_id, user_id, name)
  SELECT DISTINCT m.tenant_id, r.station_id, m.user_id, u.name
    FROM public.memberships m
    JOIN public.users u ON u.id = m.user_id
    JOIN public.role_assignments r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
   WHERE m.tenant_id = NEW.tenant_id AND m.id = v_membership AND m.deactivated_at IS NULL
     AND r.role = 'pump_attendant' AND r.station_id IS NOT NULL AND r.revoked_at IS NULL
  ON CONFLICT (tenant_id, station_id, user_id) DO UPDATE SET name = EXCLUDED.name;
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER role_assignments_attendants AFTER INSERT OR UPDATE ON role_assignments
  FOR EACH ROW WHEN (NEW.role = 'pump_attendant') EXECUTE FUNCTION app_private.refresh_station_attendants();
--> statement-breakpoint
CREATE TRIGGER memberships_attendants AFTER UPDATE OF deactivated_at ON memberships
  FOR EACH ROW EXECUTE FUNCTION app_private.refresh_station_attendants();
--> statement-breakpoint
-- The migration role owns these tables; without FORCE it can read every tenant for this one copy.
ALTER TABLE memberships NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE role_assignments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO station_attendants (tenant_id, station_id, user_id, name)
SELECT DISTINCT m.tenant_id, r.station_id, m.user_id, u.name
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  JOIN role_assignments r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
 WHERE m.deactivated_at IS NULL AND r.role = 'pump_attendant' AND r.station_id IS NOT NULL
   AND r.revoked_at IS NULL;
--> statement-breakpoint
ALTER TABLE role_assignments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('shifts');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('shift_nozzles');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('fuel_sales');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('fuel_sale_voids');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('station_attendants');
--> statement-breakpoint
-- Hard rule 4. Closing a shift (P1.3, SHF-09 to SHF-12) grants the few columns it moves; until then nothing
-- in these tables changes after it is written.
REVOKE UPDATE, DELETE, TRUNCATE ON shifts, shift_nozzles, fuel_sales, fuel_sale_voids FROM app_user;
--> statement-breakpoint
CREATE TRIGGER shifts_no_delete BEFORE DELETE ON shifts
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shifts_no_truncate BEFORE TRUNCATE ON shifts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_nozzles_no_delete BEFORE DELETE ON shift_nozzles
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_nozzles_no_truncate BEFORE TRUNCATE ON shift_nozzles
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER fuel_sales_append_only BEFORE UPDATE OR DELETE ON fuel_sales
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER fuel_sales_no_truncate BEFORE TRUNCATE ON fuel_sales
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER fuel_sale_voids_append_only BEFORE UPDATE OR DELETE ON fuel_sale_voids
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER fuel_sale_voids_no_truncate BEFORE TRUNCATE ON fuel_sale_voids
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
ALTER PUBLICATION powersync ADD TABLE shifts, shift_nozzles, fuel_sales, fuel_sale_voids, station_attendants;
