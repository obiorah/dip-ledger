CREATE TABLE "shift_reopenings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"closing_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"reopened_by" uuid NOT NULL,
	"reopened_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_reopenings_closing_key" UNIQUE("tenant_id","closing_id")
);
--> statement-breakpoint
ALTER TABLE "shift_closing_segments" ADD COLUMN "opening_meter" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "shift_reopenings" ADD CONSTRAINT "shift_reopenings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_reopenings" ADD CONSTRAINT "shift_reopenings_closing_fk" FOREIGN KEY ("tenant_id","station_id","shift_id","closing_id") REFERENCES "public"."shift_closings"("tenant_id","station_id","shift_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- SHF-17: a reopened shift waits for its correction. Any row now in the table already passes.
ALTER TABLE shifts DROP CONSTRAINT shifts_check;
--> statement-breakpoint
ALTER TABLE shifts ADD CONSTRAINT shifts_check CHECK (
  mode IN ('per_transaction', 'totals') AND status IN ('open', 'pending_approval', 'closed', 'reopened'));
--> statement-breakpoint
ALTER TABLE shift_closing_segments ADD CONSTRAINT shift_closing_segments_opening_check CHECK (opening_meter >= 0);
--> statement-breakpoint
ALTER TABLE shift_reopenings ADD CONSTRAINT shift_reopenings_check CHECK (btrim(reason) <> '');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('shift_reopenings');
--> statement-breakpoint
-- Hard rule 4, BR-SHF-12: who reopened a shift, and why, never changes.
REVOKE UPDATE, DELETE, TRUNCATE ON shift_reopenings FROM app_user;
--> statement-breakpoint
CREATE TRIGGER shift_reopenings_append_only BEFORE UPDATE OR DELETE ON shift_reopenings
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER shift_reopenings_no_truncate BEFORE TRUNCATE ON shift_reopenings
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
