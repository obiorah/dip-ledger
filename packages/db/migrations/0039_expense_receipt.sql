-- EXP1-06 (P1.6): an expense's optional receipt photo is a document of the expense, with no nozzle.
-- Reversible while no receipt is kept: drop this check and add 0034's again.
ALTER TABLE documents DROP CONSTRAINT documents_check;
--> statement-breakpoint
ALTER TABLE documents ADD CONSTRAINT documents_check CHECK (
  ((doc_type = 'meter_photo' AND entity_type = 'shift' AND nozzle_id IS NOT NULL)
    OR (doc_type = 'terminal_summary' AND entity_type = 'terminal_total' AND nozzle_id IS NULL)
    OR (doc_type = 'dip_photo' AND entity_type = 'dip' AND nozzle_id IS NULL)
    OR (doc_type = 'expense_receipt' AND entity_type = 'expense' AND nozzle_id IS NULL))
  AND content_type = 'image/jpeg' AND size_bytes > 0 AND object_path LIKE 'documents/%');
