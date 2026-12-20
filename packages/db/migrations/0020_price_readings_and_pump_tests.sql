CREATE TABLE "pump_tests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"nozzle_id" uuid NOT NULL,
	"dispensed_milli" bigint NOT NULL,
	"returned_milli" bigint NOT NULL,
	"witness" text NOT NULL,
	"reverses_id" uuid,
	"reason" text,
	"tested_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pump_tests_shift_key" UNIQUE("tenant_id","shift_id","nozzle_id","id"),
	CONSTRAINT "pump_tests_reverses_key" UNIQUE("tenant_id","reverses_id")
);
--> statement-breakpoint
CREATE TABLE "shift_price_readings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"nozzle_id" uuid NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"meter" numeric(14, 2) NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pump_tests" ADD CONSTRAINT "pump_tests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pump_tests" ADD CONSTRAINT "pump_tests_shift_nozzle_fk" FOREIGN KEY ("tenant_id","station_id","shift_id","nozzle_id") REFERENCES "public"."shift_nozzles"("tenant_id","station_id","shift_id","nozzle_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pump_tests" ADD CONSTRAINT "pump_tests_reverses_fk" FOREIGN KEY ("tenant_id","shift_id","nozzle_id","reverses_id") REFERENCES "public"."pump_tests"("tenant_id","shift_id","nozzle_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_price_readings" ADD CONSTRAINT "shift_price_readings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_price_readings" ADD CONSTRAINT "shift_price_readings_shift_nozzle_fk" FOREIGN KEY ("tenant_id","station_id","shift_id","nozzle_id") REFERENCES "public"."shift_nozzles"("tenant_id","station_id","shift_id","nozzle_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shift_price_readings_shift_idx" ON "shift_price_readings" USING btree ("tenant_id","shift_id");
--> statement-breakpoint
ALTER TABLE shift_price_readings ADD CONSTRAINT shift_price_readings_check CHECK (
  meter >= 0 AND read_at >= effective_at);
--> statement-breakpoint
-- SHF-08: no more goes back to the tank than came out, and taking a test back needs a reason.
ALTER TABLE pump_tests ADD CONSTRAINT pump_tests_check CHECK (
  dispensed_milli > 0 AND returned_milli BETWEEN 0 AND dispensed_milli AND btrim(witness) <> ''
  AND (reverses_id IS NULL) = (reason IS NULL) AND btrim(coalesce(reason, 'none')) <> ''
  AND reverses_id IS DISTINCT FROM id);
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('shift_price_readings');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('pump_tests');
--> statement-breakpoint
-- Hard rule 4.
REVOKE UPDATE, DELETE, TRUNCATE ON shift_price_readings, pump_tests FROM app_user;
--> statement-breakpoint
CREATE TRIGGER shift_price_readings_append_only BEFORE UPDATE OR DELETE ON shift_price_readings
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_price_readings_no_truncate BEFORE TRUNCATE ON shift_price_readings
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER pump_tests_append_only BEFORE UPDATE OR DELETE ON pump_tests
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER pump_tests_no_truncate BEFORE TRUNCATE ON pump_tests
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
ALTER PUBLICATION powersync ADD TABLE shift_price_readings, pump_tests, meter_resets;
