ALTER TABLE "shifts" ADD COLUMN "attendant_name" text;--> statement-breakpoint
ALTER TABLE "shifts" ADD COLUMN "attendant_role" text;--> statement-breakpoint

-- Hand-written below. Reversible: drop the two columns.

-- SHF-15: shifts from before this migration get the worker's name and role from today's staff records:
-- the first of owner, station manager, pump attendant, ... they hold at the shift's station. app_owner is
-- itself held to RLS by FORCE, so it is lifted for the backfill and put back in this transaction.
ALTER TABLE shifts NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memberships NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE role_assignments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
UPDATE shifts s SET
  attendant_name = (SELECT u.name FROM users u WHERE u.id = s.attendant_id),
  attendant_role = (
    SELECT r.role FROM memberships m
      JOIN role_assignments r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
     WHERE m.tenant_id = s.tenant_id AND m.user_id = s.attendant_id AND r.revoked_at IS NULL
       AND (r.station_id IS NULL OR r.station_id = s.station_id)
     ORDER BY array_position(
       ARRAY['owner', 'station_manager', 'pump_attendant', 'mart_cashier', 'storekeeper', 'accountant'],
       r.role)
     LIMIT 1);
--> statement-breakpoint
ALTER TABLE shifts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE role_assignments FORCE ROW LEVEL SECURITY;
