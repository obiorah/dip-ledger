ALTER TABLE "prices" DROP CONSTRAINT "prices_scope_effective_at_key";--> statement-breakpoint
ALTER TABLE "prices" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prices" ADD COLUMN "cancelled_by" uuid;--> statement-breakpoint

-- Hand-written below. Reversible while no price has been cancelled: drop the index and the two columns, and
-- put back the unique constraint, the grant and the function of migration 0015.

-- BR-PRC-01: a cancelled price gives its time back, so a corrected one can start then.
CREATE UNIQUE INDEX prices_scope_effective_at_key
  ON prices (tenant_id, product_id, unit_id, station_id, effective_at)
  NULLS NOT DISTINCT WHERE cancelled_at IS NULL;
--> statement-breakpoint
ALTER TABLE prices ADD CONSTRAINT prices_cancelled_check
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL));
--> statement-breakpoint
GRANT UPDATE (cancelled_at, cancelled_by) ON prices TO app_user;
--> statement-breakpoint
-- SET-10 (CTO decisions, 19 Dec 2026): one change at a time, either an end for a station price that has not
-- ended, or the cancellation of a price that has not started. A cancelled price never changes again.
CREATE OR REPLACE FUNCTION app_private.prices_only_end() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF OLD.cancelled_at IS NULL AND (
       ((to_jsonb(NEW) - 'ends_at' - 'ended_by') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'ends_at' - 'ended_by')
         AND NEW.ends_at IS NOT NULL AND (OLD.ends_at IS NULL OR OLD.ends_at > now()))
       OR
       ((to_jsonb(NEW) - 'cancelled_at' - 'cancelled_by')
           IS NOT DISTINCT FROM (to_jsonb(OLD) - 'cancelled_at' - 'cancelled_by')
         AND NEW.cancelled_at IS NOT NULL AND OLD.effective_at > now())
     ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'prices are append-only: only an end, or a cancellation before the start, can be added'
    USING ERRCODE = 'insufficient_privilege';
END
$fn$;
