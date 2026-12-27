CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"doc_type" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"nozzle_id" uuid,
	"object_path" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"stored_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_entity_idx" ON "documents" USING btree ("tenant_id","entity_type","entity_id");--> statement-breakpoint
-- NFR-22: a photo is a meter photo of a shift (naming its nozzle) or a terminal's summary; JPEG, not empty.
ALTER TABLE documents ADD CONSTRAINT documents_check CHECK (
  ((doc_type = 'meter_photo' AND entity_type = 'shift' AND nozzle_id IS NOT NULL)
    OR (doc_type = 'terminal_summary' AND entity_type = 'terminal_total' AND nozzle_id IS NULL))
  AND content_type = 'image/jpeg' AND size_bytes > 0 AND object_path LIKE 'documents/%');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('documents');
--> statement-breakpoint
-- Hard rule 4: a kept photo never changes or goes away; its size counts in the plan's storage.
REVOKE UPDATE, DELETE, TRUNCATE ON documents FROM app_user;
--> statement-breakpoint
CREATE TRIGGER documents_append_only BEFORE UPDATE OR DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER documents_no_truncate BEFORE TRUNCATE ON documents
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
