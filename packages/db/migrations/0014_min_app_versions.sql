CREATE TABLE "min_app_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" text,
	"effective_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "min_app_versions_effective_at_idx" ON "min_app_versions" USING btree ("effective_at");--> statement-breakpoint

-- Hand-written below. Reversible: DROP TABLE min_app_versions.

-- DEV-12 / ADM-09: platform data, so no tenant_id or RLS. app_user may only read it.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON min_app_versions FROM app_user;
--> statement-breakpoint
ALTER TABLE min_app_versions ADD CONSTRAINT min_app_versions_version_check
  CHECK (version ~ '^[0-9]{1,9}[.][0-9]{1,9}[.][0-9]{1,9}$');
--> statement-breakpoint
-- Append-only: a change is a new row, so the table is its own audit trail.
CREATE TRIGGER min_app_versions_append_only BEFORE UPDATE OR DELETE ON min_app_versions
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER min_app_versions_no_truncate BEFORE TRUNCATE ON min_app_versions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
