ALTER TABLE "devices" ADD COLUMN "pending_uploads" integer;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "app_version" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "battery_percent" smallint;
-- Hand-written below. Reversible: drop the three columns.
-- DEV-10: what each device reported at its last contact. Operational state on the device row,
-- overwritten at each sync; not a ledger.
