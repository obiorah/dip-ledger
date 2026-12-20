CREATE TABLE "push_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"token" text NOT NULL,
	"p256dh" text,
	"auth" text,
	"device_id" uuid,
	"session_id" uuid NOT NULL,
	"ticket_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_tokens_token_key" UNIQUE("tenant_id","token")
);
--> statement-breakpoint
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_membership_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."memberships"("tenant_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_tokens_person_idx" ON "push_tokens" USING btree ("tenant_id","user_id");
--> statement-breakpoint
-- A browser gives two keys to encrypt with; the app is always on a registered device.
ALTER TABLE push_tokens ADD CONSTRAINT push_tokens_check CHECK (
  (kind = 'web' AND p256dh IS NOT NULL AND auth IS NOT NULL AND device_id IS NULL)
  OR (kind = 'expo' AND p256dh IS NULL AND auth IS NULL AND device_id IS NOT NULL));
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('push_tokens');
