CREATE TABLE "till_terminal_totals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"till_session_id" uuid NOT NULL,
	"label" text NOT NULL,
	"total_kobo" bigint NOT NULL,
	"reason" text,
	"entered_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "till_terminal_totals" ADD CONSTRAINT "till_terminal_totals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_terminal_totals" ADD CONSTRAINT "till_terminal_totals_till_fk" FOREIGN KEY ("tenant_id","station_id","till_session_id") REFERENCES "public"."till_sessions"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "till_terminal_totals_till_idx" ON "till_terminal_totals" USING btree ("tenant_id","till_session_id");--> statement-breakpoint
-- PRD-GAPS No. 112 (ADR 0038). Hand-written from here. Reversible: drop the table.
ALTER TABLE till_terminal_totals ADD CONSTRAINT till_terminal_totals_check CHECK (
  total_kobo >= 0 AND btrim(label) <> '' AND btrim(reason) <> '');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('till_terminal_totals');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON till_terminal_totals FROM app_user;
--> statement-breakpoint
CREATE TRIGGER till_terminal_totals_append_only BEFORE UPDATE OR DELETE ON till_terminal_totals
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER till_terminal_totals_no_truncate BEFORE TRUNCATE ON till_terminal_totals
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
