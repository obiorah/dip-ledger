ALTER TABLE "terminal_totals" ADD COLUMN "reason" text;--> statement-breakpoint
-- PRD-GAPS No. 10 (ADR 0038). Hand-written from here. Reversible: drop the column.
ALTER TABLE terminal_totals ADD CONSTRAINT terminal_totals_reason_check CHECK (btrim(reason) <> '');
