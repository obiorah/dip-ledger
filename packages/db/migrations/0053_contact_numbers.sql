CREATE TABLE "marketing_answers" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "marketing_answers_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"agreed" boolean NOT NULL,
	"wording" text NOT NULL,
	"answered_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "whatsapp" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "numbers_ask_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "whatsapp" text;--> statement-breakpoint
ALTER TABLE "signups" ADD COLUMN "whatsapp" text;--> statement-breakpoint
ALTER TABLE "signups" ADD COLUMN "marketing_agreed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "signups" ADD COLUMN "marketing_wording" text;--> statement-breakpoint
ALTER TABLE "marketing_answers" ADD CONSTRAINT "marketing_answers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marketing_answers_user_idx" ON "marketing_answers" USING btree ("user_id","seq");
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON marketing_answers FROM app_user;
--> statement-breakpoint
CREATE TRIGGER marketing_answers_append_only BEFORE UPDATE OR DELETE ON marketing_answers
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER marketing_answers_no_truncate BEFORE TRUNCATE ON marketing_answers
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- ADM-02, ADM-03, ADR 0031: what the console needs for the contacts, and nothing more.
GRANT SELECT (whatsapp) ON users TO app_console;
--> statement-breakpoint
GRANT SELECT (seq, user_id, agreed, answered_at) ON marketing_answers TO app_console;
--> statement-breakpoint
SELECT app_private.console_may_read('role_assignments', 'station_id');
--> statement-breakpoint
-- ONB-01: the numbers already stored, in the form +2348031234567. The same rule as readPhone in packages/domain,
-- which a test compares with this. One that cannot be read for sure stays as typed.
CREATE FUNCTION pg_temp.read_phone(typed text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  WITH cleaned AS (
    SELECT btrim(typed) LIKE '+%' AS plus, regexp_replace(typed, '\D', '', 'g') AS digits
     WHERE btrim(typed) ~ '^\+?[0-9][0-9 ().-]*$'
  ), parts AS (
    SELECT plus OR digits LIKE '00%' AS abroad,
           CASE WHEN plus THEN digits ELSE regexp_replace(digits, '^00', '') END AS whole, digits
      FROM cleaned
  ), read AS (
    SELECT CASE WHEN abroad AND whole LIKE '234%' THEN regexp_replace(substr(whole, 4), '^0', '')
                WHEN NOT abroad AND digits LIKE '0%' THEN substr(digits, 2) END AS national,
           abroad, whole, digits
      FROM parts
  )
  SELECT CASE WHEN national IS NOT NULL THEN
                CASE WHEN national ~ '^[789][01]\d{8}$' OR national ~ '^(?![789][01])[1-9]\d{7,8}$'
                     THEN '+234' || national END
              WHEN abroad THEN CASE WHEN whole ~ '^[1-9]\d{7,14}$' THEN '+' || whole END
              WHEN digits ~ '^234[789][01]\d{8}$' THEN '+' || digits END
    FROM read
$$;
--> statement-breakpoint
UPDATE users SET phone = pg_temp.read_phone(phone) WHERE pg_temp.read_phone(phone) IS NOT NULL;
--> statement-breakpoint
UPDATE signups SET phone = pg_temp.read_phone(phone) WHERE pg_temp.read_phone(phone) IS NOT NULL;
