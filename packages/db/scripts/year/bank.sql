-- The bank of one business for its year, run by ../seed-year.ts after the newest migration: a lodgement for every day, a statement a week
-- with every fuel transfer and a card settlement a day, and the transfers older than 30 days matched.
CREATE TEMP TABLE me ON COMMIT DROP AS SELECT t.id AS t,
  (SELECT m.user_id FROM memberships m JOIN role_assignments r ON r.membership_id = m.id AND r.role = 'owner' WHERE m.tenant_id = t.id LIMIT 1) AS who,
  ((now() AT TIME ZONE 'Africa/Lagos') - interval '6 hours')::date AS today, gen_random_uuid() AS account
  FROM tenants t WHERE t.id = current_setting('year.tenant')::uuid;
INSERT INTO bank_accounts (id, tenant_id, bank_name, name, last_digits, created_by) SELECT account, t, 'First Bank', 'Main', '4821', who FROM me;
CREATE TEMP TABLE lo ON COMMIT DROP AS
  SELECT gen_random_uuid() AS id, s.station_id, s.trading_day AS day, sum(d.declared_cash_kobo) AS kobo
    FROM me JOIN shifts s ON s.tenant_id = me.t JOIN shift_declarations d ON d.shift_id = s.id AND d.tenant_id = s.tenant_id
   WHERE s.trading_day < me.today - 1 GROUP BY s.station_id, s.trading_day;
INSERT INTO lodgements (id, tenant_id, station_id, bank_account_id, amount_kobo, reference, lodged_on, trading_day, created_by, created_at)
  SELECT id, t, station_id, account, kobo, 'T-' || to_char(day, 'YYMMDD'), day + 1, day + 1, who, (day + 1 + time '10:00') AT TIME ZONE 'Africa/Lagos' FROM lo, me;
INSERT INTO lodgement_days (tenant_id, station_id, lodgement_id, covered_day, amount_kobo) SELECT t, station_id, id, day, kobo FROM lo, me;
CREATE TEMP TABLE li ON COMMIT DROP AS
  SELECT gen_random_uuid() AS id, f.id AS sale_id, f.station_id, f.trading_day, (f.sold_at AT TIME ZONE 'Africa/Lagos')::date AS day, f.amount_kobo, 'NIP TRANSFER ' || f.reference AS narration, f.reference
    FROM me JOIN fuel_sales f ON f.tenant_id = me.t AND f.method = 'transfer'
  UNION ALL SELECT gen_random_uuid(), NULL, station_id, NULL, trading_day + 1, sum(total_kobo), 'POS SETTLEMENT', NULL
    FROM me JOIN terminal_totals p ON p.tenant_id = me.t GROUP BY station_id, trading_day;
ANALYZE li;
CREATE TEMP TABLE st ON COMMIT DROP AS
  SELECT gen_random_uuid() AS id, date_trunc('week', day)::date AS week, count(*) AS n, min(day) AS from_day, max(day) AS to_day
    FROM li, me WHERE day < date_trunc('week', me.today)::date GROUP BY 2;
INSERT INTO bank_statements (id, tenant_id, bank_account_id, file_name, from_day, to_day, lines_in_file, lines_added, trading_day, created_by, created_at)
  SELECT id, t, account, 'week-' || week || '.csv', from_day, to_day, n, n, week + 7, who, week + 7 + time '09:00' FROM st, me ORDER BY week;
INSERT INTO bank_statement_lines (id, tenant_id, bank_account_id, statement_id, file_row, line_day, amount_kobo, narration, reference)
  SELECT li.id, t, account, st.id, 1 + row_number() OVER (PARTITION BY st.id ORDER BY day, li.id), day, amount_kobo, narration, reference
    FROM me, li JOIN st ON st.week = date_trunc('week', li.day)::date;
INSERT INTO bank_matches (tenant_id, line_id, record_kind, record_id, station_id, amount_kobo, trading_day, matched_by, matched_at)
  SELECT t, li.id, 'fuel_sale', sale_id, station_id, amount_kobo, st.week + 7, who, st.week + 7 + time '10:00'
    FROM me, li JOIN st ON st.week = date_trunc('week', li.day)::date WHERE sale_id IS NOT NULL AND li.day < me.today - 30;
