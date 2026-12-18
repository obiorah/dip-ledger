ALTER TABLE "devices" ADD COLUMN "last_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "clock_offset_ms" bigint;
-- Hand-written below. Reversible: drop the two columns.
-- DEV-04 / DEV-S3: each device's last sync and its clock offset from server time. Operational
-- state on the device row, overwritten at each sync; not a ledger.
