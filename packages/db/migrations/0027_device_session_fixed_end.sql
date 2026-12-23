-- PLT-05: a station device session ends 12 hours after the PIN sign-in (CTO decision, 16 Dec 2026, confirmed
-- 22 Dec 2026). Better Auth refreshes a session when it reads it, which moved a device session's end to its
-- 7-day default. For a device session the end never moves later; it may still move earlier (sign-out).
-- Web sessions (no device_id) refresh as before.
-- Reversible: DROP TRIGGER sessions_device_end_fixed ON sessions; DROP FUNCTION app_private.device_session_end_fixed();
CREATE FUNCTION app_private.device_session_end_fixed() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF OLD.device_id IS NOT NULL AND NEW.expires_at > OLD.expires_at THEN
    NEW.expires_at := OLD.expires_at;
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER sessions_device_end_fixed BEFORE UPDATE OF expires_at ON sessions
  FOR EACH ROW EXECUTE FUNCTION app_private.device_session_end_fixed();
