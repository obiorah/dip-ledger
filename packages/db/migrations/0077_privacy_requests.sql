CREATE TABLE "privacy_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"person_name" text NOT NULL,
	"contact" text NOT NULL,
	"business" text,
	"details" text,
	"received_on" date NOT NULL,
	"due_on" date NOT NULL,
	"created_by" uuid NOT NULL,
	"created_by_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"answered_by" uuid,
	"answered_by_email" text,
	"answer" text,
	CONSTRAINT "privacy_requests_answer" CHECK ((answered_at IS NULL) = (answer IS NULL) AND (answered_at IS NULL) = (answered_by IS NULL))
);
--> statement-breakpoint
-- NFR-08: only the console reaches it. It writes one down, and may add the answer.
REVOKE ALL ON privacy_requests FROM app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (answered_at, answered_by, answered_by_email, answer) ON privacy_requests TO app_console;
