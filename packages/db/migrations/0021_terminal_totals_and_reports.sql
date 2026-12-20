CREATE TABLE "terminal_totals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"trading_day" date NOT NULL,
	"shift_id" uuid,
	"label" text NOT NULL,
	"total_kobo" bigint NOT NULL,
	"entered_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"off_device_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "shift_decisions" ADD COLUMN "decided_by_name" text;--> statement-breakpoint
ALTER TABLE "shifts" ADD COLUMN "off_device_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "terminal_totals" ADD CONSTRAINT "terminal_totals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_totals" ADD CONSTRAINT "terminal_totals_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_totals" ADD CONSTRAINT "terminal_totals_shift_fk" FOREIGN KEY ("tenant_id","station_id","shift_id") REFERENCES "public"."shifts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "terminal_totals_station_day_idx" ON "terminal_totals" USING btree ("tenant_id","station_id","trading_day");
--> statement-breakpoint
ALTER TABLE terminal_totals ADD CONSTRAINT terminal_totals_check CHECK (btrim(label) <> '' AND total_kobo >= 0);
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('terminal_totals');
--> statement-breakpoint
-- Hard rule 4: what was entered never changes. `off_device_at` only says whether devices still download it.
REVOKE UPDATE, DELETE, TRUNCATE ON terminal_totals FROM app_user;
--> statement-breakpoint
GRANT UPDATE (off_device_at) ON terminal_totals, shifts TO app_user;
--> statement-breakpoint
CREATE TRIGGER terminal_totals_no_delete BEFORE DELETE ON terminal_totals
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER terminal_totals_no_truncate BEFORE TRUNCATE ON terminal_totals
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
ALTER PUBLICATION powersync ADD TABLE terminal_totals, shift_closings, shift_closing_segments;
