ALTER TABLE "tenants" ADD COLUMN "summary_time" time DEFAULT '22:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "summary_time_set_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "email_text" text;