CREATE TABLE "sync_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"op_id" text NOT NULL,
	"op" text NOT NULL,
	"table_name" text NOT NULL,
	"record_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"client_created_at" timestamp with time zone NOT NULL,
	"user_id" uuid,
	"status" text NOT NULL,
	"code" text,
	"reason" text,
	"from_revoked_device" boolean DEFAULT false NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_uploads_device_op_key" UNIQUE("tenant_id","device_id","op_id")
);
--> statement-breakpoint
ALTER TABLE "sync_uploads" ADD CONSTRAINT "sync_uploads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_uploads" ADD CONSTRAINT "sync_uploads_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint

-- Hand-written below. Reversible: drop the publication and the table.

-- DEV-02: the upload journal is tenant data.
SELECT app_private.enable_tenant_rls('sync_uploads');
--> statement-breakpoint
ALTER TABLE sync_uploads ADD CONSTRAINT sync_uploads_status_check CHECK (status IN ('applied', 'held', 'rejected'));
--> statement-breakpoint
ALTER TABLE sync_uploads ADD CONSTRAINT sync_uploads_op_check CHECK (op IN ('PUT', 'PATCH', 'DELETE'));
--> statement-breakpoint
-- Held records from revoked devices, for the manager's review list.
CREATE INDEX sync_uploads_held_idx ON sync_uploads (tenant_id, received_at) WHERE from_revoked_device;
--> statement-breakpoint

-- PowerSync replicates the tables in this publication (ADR 0003). Its name is fixed by PowerSync.
-- Each later migration that adds a synced table adds it here (ALTER PUBLICATION powersync ADD TABLE);
-- infra/powersync/sync-config.yaml says which rows of it reach which device.
CREATE PUBLICATION powersync FOR TABLE tenants, stations;
