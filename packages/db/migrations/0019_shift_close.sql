CREATE TABLE "shift_closing_segments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"closing_id" uuid NOT NULL,
	"nozzle_id" uuid NOT NULL,
	"segment" integer NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"price_kobo" bigint NOT NULL,
	"end_meter" numeric(14, 2) NOT NULL,
	"returned_milli" bigint NOT NULL,
	"sold_milli" bigint NOT NULL,
	"value_kobo" bigint NOT NULL,
	"estimated" boolean DEFAULT false NOT NULL,
	CONSTRAINT "shift_closing_segments_key" UNIQUE("tenant_id","closing_id","nozzle_id","segment")
);
--> statement-breakpoint
CREATE TABLE "shift_closings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"expected_sales_kobo" bigint NOT NULL,
	"late_price_reading" boolean DEFAULT false NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_closings_version_key" UNIQUE("tenant_id","shift_id","version"),
	CONSTRAINT "shift_closings_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","shift_id","id")
);
--> statement-breakpoint
CREATE TABLE "shift_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"declaration_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"comment" text NOT NULL,
	"self_approved" boolean DEFAULT false NOT NULL,
	"decided_by" uuid NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_decisions_declaration_key" UNIQUE("tenant_id","declaration_id")
);
--> statement-breakpoint
CREATE TABLE "shift_declarations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"closing_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"card_kobo" bigint NOT NULL,
	"transfer_kobo" bigint NOT NULL,
	"expected_sales_kobo" bigint NOT NULL,
	"expected_cash_kobo" bigint NOT NULL,
	"declared_cash_kobo" bigint NOT NULL,
	"cash_count" jsonb,
	"variance_kobo" bigint NOT NULL,
	"band" text NOT NULL,
	"declared_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_declarations_attempt_key" UNIQUE("tenant_id","closing_id","attempt"),
	CONSTRAINT "shift_declarations_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","shift_id","id")
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "variance_tier1_kobo" bigint DEFAULT 100000 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "variance_tier2_kobo" bigint DEFAULT 1000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "shift_closing_segments" ADD CONSTRAINT "shift_closing_segments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_closing_segments" ADD CONSTRAINT "shift_closing_segments_closing_fk" FOREIGN KEY ("tenant_id","station_id","shift_id","closing_id") REFERENCES "public"."shift_closings"("tenant_id","station_id","shift_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_closing_segments" ADD CONSTRAINT "shift_closing_segments_nozzle_fk" FOREIGN KEY ("tenant_id","station_id","shift_id","nozzle_id") REFERENCES "public"."shift_nozzles"("tenant_id","station_id","shift_id","nozzle_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_closings" ADD CONSTRAINT "shift_closings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_closings" ADD CONSTRAINT "shift_closings_shift_fk" FOREIGN KEY ("tenant_id","station_id","shift_id") REFERENCES "public"."shifts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_decisions" ADD CONSTRAINT "shift_decisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_decisions" ADD CONSTRAINT "shift_decisions_declaration_fk" FOREIGN KEY ("tenant_id","station_id","shift_id","declaration_id") REFERENCES "public"."shift_declarations"("tenant_id","station_id","shift_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_declarations" ADD CONSTRAINT "shift_declarations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_declarations" ADD CONSTRAINT "shift_declarations_closing_fk" FOREIGN KEY ("tenant_id","station_id","shift_id","closing_id") REFERENCES "public"."shift_closings"("tenant_id","station_id","shift_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- BR-SHF-08.
ALTER TABLE tenants ADD CONSTRAINT tenants_variance_check
  CHECK (variance_tier1_kobo >= 0 AND variance_tier2_kobo >= variance_tier1_kobo);
--> statement-breakpoint
ALTER TABLE shift_closings ADD CONSTRAINT shift_closings_check CHECK (
  version >= 1 AND expected_sales_kobo >= 0);
--> statement-breakpoint
ALTER TABLE shift_closing_segments ADD CONSTRAINT shift_closing_segments_check CHECK (
  segment >= 0 AND price_kobo > 0 AND end_meter >= 0 AND returned_milli >= 0 AND sold_milli >= 0
  AND value_kobo >= 0);
--> statement-breakpoint
-- BR-SHF-06 and BR-SHF-07 as arithmetic the database holds every declaration to.
ALTER TABLE shift_declarations ADD CONSTRAINT shift_declarations_check CHECK (
  attempt >= 1 AND card_kobo >= 0 AND transfer_kobo >= 0 AND declared_cash_kobo >= 0
  AND expected_cash_kobo = expected_sales_kobo - card_kobo - transfer_kobo
  AND variance_kobo = declared_cash_kobo - expected_cash_kobo
  AND band IN ('automatic', 'manager', 'owner'));
--> statement-breakpoint
ALTER TABLE shift_decisions ADD CONSTRAINT shift_decisions_check CHECK (
  decision IN ('approve', 'reject') AND length(btrim(comment)) > 0);
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('shift_closings');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('shift_closing_segments');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('shift_declarations');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('shift_decisions');
--> statement-breakpoint
-- Hard rule 4: what was closed, declared and decided never changes.
REVOKE UPDATE, DELETE, TRUNCATE ON shift_closings, shift_closing_segments, shift_declarations, shift_decisions
  FROM app_user;
--> statement-breakpoint
CREATE TRIGGER shift_closings_append_only BEFORE UPDATE OR DELETE ON shift_closings
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_closings_no_truncate BEFORE TRUNCATE ON shift_closings
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_closing_segments_append_only BEFORE UPDATE OR DELETE ON shift_closing_segments
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_closing_segments_no_truncate BEFORE TRUNCATE ON shift_closing_segments
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_declarations_append_only BEFORE UPDATE OR DELETE ON shift_declarations
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_declarations_no_truncate BEFORE TRUNCATE ON shift_declarations
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_decisions_append_only BEFORE UPDATE OR DELETE ON shift_decisions
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_decisions_no_truncate BEFORE TRUNCATE ON shift_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- The only two things closing moves on the rows written at opening.
GRANT UPDATE (status) ON shifts TO app_user;
--> statement-breakpoint
GRANT UPDATE (released_at) ON shift_nozzles TO app_user;
--> statement-breakpoint
ALTER PUBLICATION powersync ADD TABLE shift_declarations, shift_decisions;
