CREATE TABLE "sync_attention_dealt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"upload_id" uuid NOT NULL,
	"dealt_by" uuid NOT NULL,
	"note" text,
	"dealt_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_attention_dealt_upload_key" UNIQUE("tenant_id","upload_id")
);
--> statement-breakpoint
ALTER TABLE "sync_uploads" ADD CONSTRAINT "sync_uploads_tenant_id_id_key" UNIQUE("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "sync_attention_dealt" ADD CONSTRAINT "sync_attention_dealt_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_attention_dealt" ADD CONSTRAINT "sync_attention_dealt_upload_fk" FOREIGN KEY ("tenant_id","upload_id") REFERENCES "public"."sync_uploads"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('sync_attention_dealt');
--> statement-breakpoint
-- Hard rule 4 and DEV-09 (CTO, 28 Dec 2026): a mark is never changed or taken back; the upload it
-- marks is never changed either.
REVOKE UPDATE, DELETE, TRUNCATE ON sync_attention_dealt FROM app_user;
--> statement-breakpoint
CREATE TRIGGER sync_attention_dealt_append_only BEFORE UPDATE OR DELETE ON sync_attention_dealt
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER sync_attention_dealt_no_truncate BEFORE TRUNCATE ON sync_attention_dealt
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
