-- EXP1-03 (P1.6): approved expenses paid from a shift's cash are taken off its expected cash, on a line of
-- their own (petty_cash_kobo, added in 0037). Reversible while every row has petty_cash_kobo = 0: drop this
-- check and add 0031's again.
ALTER TABLE shift_declarations DROP CONSTRAINT shift_declarations_check;
--> statement-breakpoint
ALTER TABLE shift_declarations ADD CONSTRAINT shift_declarations_check CHECK (
  attempt >= 1 AND card_kobo >= 0 AND transfer_kobo >= 0 AND declared_cash_kobo >= 0
  AND mart_cash_kobo >= 0 AND petty_cash_kobo >= 0
  AND expected_cash_kobo = expected_sales_kobo - card_kobo - transfer_kobo + mart_cash_kobo - petty_cash_kobo
  AND variance_kobo = declared_cash_kobo - expected_cash_kobo
  AND band IN ('automatic', 'manager', 'owner'));
