CREATE TABLE "setup_dismissals" (
	"tenant_id" uuid NOT NULL,
	"step" text NOT NULL,
	"dismissed_by" uuid NOT NULL,
	"dismissed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "setup_dismissals_pkey" PRIMARY KEY("tenant_id","step")
);
--> statement-breakpoint
ALTER TABLE "setup_dismissals" ADD CONSTRAINT "setup_dismissals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
SELECT app_private.enable_tenant_rls('setup_dismissals');
