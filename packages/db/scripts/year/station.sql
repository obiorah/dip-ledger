-- One station's history, run by ../seed-year.ts with these settings of the session: year.tenant, year.station, year.index and
-- year.days. Every amount is exact, so the reports of the year can be checked by hand.
CREATE OR REPLACE FUNCTION pg_temp.v(name text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('year.' || name) $$;
-- A time-ordered id as the phones make them (uuid v7).
CREATE OR REPLACE FUNCTION pg_temp.u7(at timestamptz) RETURNS uuid LANGUAGE sql VOLATILE AS $$
  SELECT (lpad(to_hex((extract(epoch FROM at) * 1000)::bigint), 12, '0') || '7' || substr(md5(random()::text), 1, 3)
    || 'a' || substr(md5(random()::text), 1, 15))::uuid $$;
CREATE TEMP TABLE me ON COMMIT DROP AS SELECT pg_temp.v('tenant')::uuid AS t, pg_temp.v('station')::uuid AS s,
  pg_temp.v('index')::int AS n, pg_temp.v('days')::int AS days,
  ((now() AT TIME ZONE 'Africa/Lagos') - interval '6 hours')::date AS today;
CREATE TEMP TABLE staff ON COMMIT DROP AS
  SELECT r.role, row_number() OVER (PARTITION BY r.role ORDER BY m.staff_number) - 1 AS nth, m.user_id, u.name
    FROM me JOIN role_assignments r ON r.tenant_id = me.t AND (r.station_id = me.s OR r.role = 'owner')
    JOIN memberships m ON m.id = r.membership_id JOIN users u ON u.id = m.user_id;
CREATE TEMP TABLE dev ON COMMIT DROP AS
  SELECT id, row_number() OVER (ORDER BY name) - 1 AS nth FROM devices, me WHERE tenant_id = me.t AND station_id = me.s;
CREATE TEMP TABLE goods ON COMMIT DROP AS
  SELECT p.id, row_number() OVER (ORDER BY p.name) - 1 AS k FROM products p, me WHERE p.tenant_id = me.t AND p.kind = 'mart';
ANALYZE goods;

-- Three tanks and five pumps of two nozzles: eight nozzles of petrol, two of diesel.
CREATE TEMP TABLE tk ON COMMIT DROP AS
  SELECT gen_random_uuid() AS id, k, p.id AS product_id, CASE WHEN k = 2 THEN 118000 ELSE 95000 END AS price
    FROM generate_series(0, 2) k CROSS JOIN me
    JOIN products p ON p.tenant_id = me.t AND p.preset_key = CASE WHEN k = 2 THEN 'AGO' ELSE 'PMS' END;
INSERT INTO tanks (id, tenant_id, station_id, product_id, name, capacity_milli, created_at)
  SELECT tk.id, t, s, product_id, 'Tank ' || (k + 1), 45000000, now() - interval '400 days' FROM tk, me;
INSERT INTO tank_calibration_rows (tenant_id, station_id, tank_id, dip_mm, volume_milli)
  SELECT t, s, tk.id, mm, mm * 10000 FROM tk, me, generate_series(0, 4500, 10) mm;
CREATE TEMP TABLE pu ON COMMIT DROP AS SELECT gen_random_uuid() AS id, k FROM generate_series(0, 4) k;
INSERT INTO pumps (id, tenant_id, station_id, name, created_at)
  SELECT id, t, s, 'Pump ' || (k + 1), now() - interval '400 days' FROM pu, me;
CREATE TEMP TABLE nz ON COMMIT DROP AS
  SELECT gen_random_uuid() AS id, i AS k, pu.id AS pump_id, tk.id AS tank_id, tk.product_id, tk.price
    FROM generate_series(0, 9) g(i) JOIN pu ON pu.k = i / 2 JOIN tk ON tk.k = CASE WHEN i >= 8 THEN 2 ELSE i % 2 END;

-- Litres by nozzle and day: whole twenties, so each of its 20 sales is whole litres.
CREATE TEMP TABLE nd ON COMMIT DROP AS
  SELECT d, me.today - d AS day, nz.k, 20 * (10 + (d * 7 + nz.k * 3 + me.n) % 11) AS litres,
         sum(20 * (10 + (d * 7 + nz.k * 3 + me.n) % 11)) OVER (PARTITION BY nz.k ORDER BY d DESC) AS cum
    FROM me, generate_series(0, me.days) d, nz;
ANALYZE nd;
INSERT INTO nozzles (id, tenant_id, station_id, pump_id, tank_id, name, starting_meter, meter_reading, created_at)
  SELECT nz.id, t, s, pump_id, tank_id, CASE WHEN nz.k % 2 = 0 THEN 'A' ELSE 'B' END, 1000,
         1000 + coalesce((SELECT max(cum) FROM nd WHERE nd.k = nz.k AND d > 0), 0), now() - interval '400 days' FROM nz, me;

-- Three shifts a day, each with its own nozzles. Today's first one is still open.
CREATE TEMP TABLE sh ON COMMIT DROP AS
  SELECT d, h AS nth, today - d AS day, (today - d + time '07:00' + h * interval '5 hours') AT TIME ZONE 'Africa/Lagos' AS at
    FROM me JOIN generate_series(0, me.days) d ON true CROSS JOIN generate_series(0, 2) AS g(h)
   WHERE (d > 0 OR h = 0);
ALTER TABLE sh ADD id uuid, ADD closing uuid, ADD who uuid, ADD device uuid;
UPDATE sh SET at = least(at, now() - interval '2 hours') WHERE d = 0;
UPDATE sh SET id = pg_temp.u7(at), closing = pg_temp.u7(at + interval '4 hours 30 minutes'),
  who = (SELECT user_id FROM staff WHERE role = 'pump_attendant' AND staff.nth = sh.nth),
  device = (SELECT id FROM dev WHERE dev.nth = 0);
ANALYZE sh;
INSERT INTO shifts (id, tenant_id, station_id, attendant_id, mode, status, opened_at, trading_day, created_by, device_id,
    received_at, off_device_at, attendant_name, attendant_role)
  SELECT id, t, s, who, 'per_transaction', CASE WHEN d = 0 THEN 'open' ELSE 'closed' END, at, day, who, device,
         at, CASE WHEN d > 2 THEN at + interval '2 days' END, (SELECT name FROM staff WHERE user_id = who LIMIT 1), 'pump_attendant'
    FROM sh, me ORDER BY at;
CREATE TEMP TABLE ln ON COMMIT DROP AS
  SELECT sh.*, nz.id AS nozzle_id, nz.k, nz.tank_id, nz.product_id, nz.price, nd.litres, nd.cum
    FROM sh JOIN nz ON nz.k % 3 = sh.nth JOIN nd ON nd.k = nz.k AND nd.d = sh.d;
ANALYZE ln;
INSERT INTO shift_nozzles (tenant_id, station_id, shift_id, nozzle_id, tank_id, product_id, opening_meter, previous_meter, released_at)
  SELECT t, s, id, nozzle_id, tank_id, product_id, 1000 + cum - litres, 1000 + cum - litres,
         CASE WHEN d > 0 THEN at + interval '4 hours 30 minutes' END FROM ln, me ORDER BY at;
-- 10 in cash, 8 by card and 2 by transfer of each nozzle's 20 sales.
CREATE TEMP TABLE fs ON COMMIT DROP AS
  SELECT pg_temp.u7(w.at) AS id, ln.id AS shift_id, nozzle_id, product_id, price, litres / 20 AS l, w.at, day, who, device, d,
         CASE WHEN i <= 10 THEN 'cash' WHEN i <= 18 THEN 'card' ELSE 'transfer' END AS method, i
    FROM ln CROSS JOIN generate_series(1, 20) i
    CROSS JOIN LATERAL (SELECT ln.at + CASE WHEN d = 0 THEN i * interval '5 minutes' ELSE i * interval '12 minutes' END + ln.k * interval '7 seconds' AS at) w;
ANALYZE fs;
INSERT INTO fuel_sales (id, tenant_id, station_id, shift_id, nozzle_id, product_id, entered_as, quantity_milli, unit_price_kobo,
    amount_kobo, price_in_force_kobo, method, reference, sold_at, trading_day, created_by, device_id, received_at)
  SELECT id, t, s, shift_id, nozzle_id, product_id, 'litres', l * 1000, price, l * price, price, method,
         CASE WHEN method = 'transfer' THEN 'TRF' || substr(id::text, 29) END, at, day, who, device, at + interval '5 seconds'
    FROM fs, me ORDER BY at;
INSERT INTO shift_closings (id, tenant_id, station_id, shift_id, version, closed_at, expected_sales_kobo, created_by, device_id, received_at)
  SELECT closing, t, s, id, 1, at + interval '4 hours 30 minutes', sum(litres * price), who, device, at + interval '4 hours 30 minutes'
    FROM ln, me WHERE d > 0 GROUP BY closing, t, s, id, at, who, device ORDER BY at;
INSERT INTO shift_closing_segments (tenant_id, station_id, shift_id, closing_id, nozzle_id, segment, starts_at, price_kobo,
    end_meter, returned_milli, sold_milli, value_kobo, opening_meter)
  SELECT t, s, id, closing, nozzle_id, 0, at, price, 1000 + cum, 0, litres * 1000, litres * price, 1000 + cum - litres
    FROM ln, me WHERE d > 0 ORDER BY at;
INSERT INTO shift_declarations (id, tenant_id, station_id, shift_id, closing_id, attempt, card_kobo, transfer_kobo, expected_sales_kobo,
    expected_cash_kobo, declared_cash_kobo, variance_kobo, band, declared_at, created_by, device_id, received_at)
  SELECT pg_temp.u7(at + interval '4 hours 31 minutes'), t, s, id, closing, 1, v * 4 / 10, v / 10, v, v / 2, v / 2 - x, -x, 'automatic',
         at + interval '4 hours 31 minutes', who, device, at + interval '4 hours 31 minutes'
    FROM (SELECT id, closing, at, who, device, d, sum(litres * price) AS v, CASE WHEN d % 5 = 0 THEN 5000 ELSE 0 END AS x
            FROM ln WHERE d > 0 GROUP BY id, closing, at, who, device, d) c, me ORDER BY at;
INSERT INTO terminal_totals (id, tenant_id, station_id, trading_day, shift_id, label, total_kobo, entered_at, created_by, device_id, received_at)
  SELECT pg_temp.u7(at + interval '4 hours 32 minutes'), t, s, day, id, 'POS 1', sum(litres * price) * 4 / 10, at + interval '4 hours 32 minutes', who, device, at
    FROM ln, me WHERE d > 0 GROUP BY t, s, day, id, at, who, device ORDER BY at;
INSERT INTO tank_ledger (tenant_id, station_id, tank_id, product_id, entry_type, quantity_milli, trading_day, occurred_at,
    source_type, source_id, closing_version, posted_at)
  SELECT t, s, tank_id, product_id, 'sale', -sum(litres) * 1000, day, at + interval '4 hours 30 minutes', 'shift_closing', closing, 1, at + interval '4 hours 30 minutes'
    FROM ln, me WHERE d > 0 GROUP BY t, s, tank_id, product_id, day, at, closing ORDER BY at;

-- Every fourth day a tank gets back what it sold in four days.
CREATE TEMP TABLE td ON COMMIT DROP AS
  SELECT *, CASE WHEN (d + k) % 4 = 0 THEN sum(sold) OVER (PARTITION BY k ORDER BY d DESC ROWS 3 PRECEDING) ELSE 0 END AS got
    FROM (SELECT tk.k, tk.id AS tank_id, tk.product_id, tk.price, nd.d, nd.day, sum(nd.litres) AS sold FROM nd JOIN nz ON nz.k = nd.k JOIN tk ON tk.id = nz.tank_id
           WHERE nd.d > 0 GROUP BY tk.k, tk.id, tk.product_id, tk.price, nd.d, nd.day) x;
ALTER TABLE td ADD level numeric, ADD mgr uuid, ADD device uuid;
UPDATE td SET level = l.level, mgr = (SELECT user_id FROM staff WHERE role = 'station_manager'), device = (SELECT id FROM dev WHERE nth = 1)
  FROM (SELECT k, d, 25000 + sum(got - sold) OVER (PARTITION BY k ORDER BY d DESC) AS level FROM td) l WHERE l.k = td.k AND l.d = td.d;
ANALYZE td;
INSERT INTO dips (id, tenant_id, station_id, tank_id, purpose, dip_mm, volume_milli, dipped_at, trading_day, created_by, device_id, received_at, off_device_at)
  SELECT pg_temp.u7(at), t, s, tank_id, purpose, litres / 10, litres * 1000, at, day, mgr, device, at, at + interval '3 days'
    FROM (SELECT td.*, 'opening' AS purpose, level - got + sold AS litres, (day + time '06:10') AT TIME ZONE 'Africa/Lagos' AS at FROM td
          UNION ALL SELECT td.*, 'closing', level - (d % 7) * 3, (day + 1 + time '05:30') AT TIME ZONE 'Africa/Lagos' FROM td) x, me
   ORDER BY at;
CREATE TEMP TABLE dl ON COMMIT DROP AS
  SELECT pg_temp.u7(at) AS id, pg_temp.u7(at - interval '40 minutes') AS before_id, pg_temp.u7(at - interval '1 minute') AS after_id, x.*
    FROM (SELECT td.*, (day + time '12:00') AT TIME ZONE 'Africa/Lagos' AS at FROM td WHERE got > 0) x;
INSERT INTO dips (id, tenant_id, station_id, tank_id, purpose, dip_mm, volume_milli, dipped_at, trading_day, created_by, device_id, received_at, off_device_at)
  SELECT before_id, t, s, tank_id, 'delivery_before', 1000, 10000000, at - interval '40 minutes', day, mgr, device, at, at + interval '3 days' FROM dl, me
  UNION ALL SELECT after_id, t, s, tank_id, 'delivery_after', 1000 + got / 10, 10000000 + got * 1000, at - interval '1 minute', day, mgr, device, at, at + interval '3 days' FROM dl, me;
INSERT INTO deliveries (id, tenant_id, station_id, product_id, depot, supplier, waybill_no, truck_no, driver_name, waybill_milli, received_milli,
    short_milli, discharge_started_at, discharge_ended_at, trading_day, created_by, device_id, received_at, off_device_at)
  SELECT id, t, s, product_id, 'Apapa', 'Lagos Fuels', 'WB-' || n || '-' || d || '-' || k, 'LAG-' || k, 'Sani', got * 1000 + 50000, got * 1000, 50000,
         at - interval '35 minutes', at - interval '5 minutes', day, mgr, device, at, at + interval '3 days' FROM dl, me ORDER BY at;
INSERT INTO delivery_tanks (id, tenant_id, station_id, delivery_id, tank_id, before_dip_id, after_dip_id, nothing_sold, sold_during_milli, received_milli)
  SELECT gen_random_uuid(), t, s, id, tank_id, before_id, after_id, true, 0, got * 1000 FROM dl, me;
INSERT INTO delivery_costs (id, tenant_id, station_id, delivery_id, product_cost_per_unit_kobo, freight_kobo, other_costs_kobo, entered_by, entered_at)
  SELECT gen_random_uuid(), t, s, id, price - 9000 + (d % 5) * 300, 5000000, 0, mgr, at FROM dl, me;
INSERT INTO tank_ledger (tenant_id, station_id, tank_id, product_id, entry_type, quantity_milli, trading_day, occurred_at, source_type, source_id, posted_at)
  SELECT t, s, tank_id, product_id, 'delivery', got * 1000, day, at - interval '5 minutes', 'delivery', id, at FROM dl, me;

-- Two tills a day, 40 sales each, every second one of two items.
CREATE TEMP TABLE ti ON COMMIT DROP AS
  SELECT d, h AS nth, today - d AS day, (today - d + time '08:00' + h * interval '6 hours') AT TIME ZONE 'Africa/Lagos' AS at
    FROM me JOIN generate_series(1, me.days) d ON true CROSS JOIN generate_series(0, 1) AS g(h);
ALTER TABLE ti ADD id uuid, ADD who uuid, ADD device uuid, ADD who_name text;
UPDATE ti SET id = pg_temp.u7(at), device = (SELECT id FROM dev WHERE nth = 1), who = x.user_id, who_name = x.name
  FROM staff x WHERE x.role = 'mart_cashier' AND x.nth = ti.nth;
ANALYZE ti;
INSERT INTO till_sessions (id, tenant_id, station_id, cashier_id, cashier_name, opening_float_kobo, status, opened_at, trading_day, created_by,
    device_id, received_at, off_device_at)
  SELECT id, t, s, who, who_name, 1000000, 'closed', at, day, who, device, at, CASE WHEN d > 2 THEN at + interval '2 days' END FROM ti, me ORDER BY at;
CREATE TEMP TABLE ms ON COMMIT DROP AS
  SELECT pg_temp.u7(w.at) AS id, ti.id AS till, i, w.at, day, d, nth, who, device, 1 + (i + 1) % 2 AS many,
         CASE WHEN i <= 24 THEN 'cash' WHEN i <= 36 THEN 'card' ELSE 'transfer' END AS method
    FROM ti CROSS JOIN generate_series(1, 40) i CROSS JOIN LATERAL (SELECT ti.at + i * interval '8 minutes' AS at) w;
ANALYZE ms;
INSERT INTO mart_sales (id, tenant_id, station_id, till_session_id, receipt_no, receipt_seq, gross_kobo, discount_kobo, total_kobo, vat_kobo,
    sold_at, trading_day, created_by, device_id, received_at)
  SELECT id, t, s, till, 'Y' || n || '-' || ((days - d) * 80 + nth * 40 + i), (days - d) * 80 + nth * 40 + i, many * 50000, 0, many * 50000, many * 3488, at, day, who, device, at
    FROM ms, me ORDER BY at;
CREATE TEMP TABLE ml ON COMMIT DROP AS
  SELECT pg_temp.u7(ms.at) AS id, ms.id AS sale_id, ms.till, ms.at, ms.day, j, goods.id AS product_id
    FROM me, ms CROSS JOIN generate_series(1, 2) j
    JOIN goods ON goods.k = (ms.d * 977 + ms.nth * 131 + ms.i * 37 + j * 11) % (SELECT count(*) FROM goods)
   WHERE j <= ms.many;
CREATE INDEX ON ml (sale_id);
ANALYZE ml;
INSERT INTO mart_sale_lines (id, tenant_id, station_id, till_session_id, sale_id, line_no, product_id, unit_name, factor_milli, quantity_milli,
    base_quantity_milli, unit_price_kobo, price_source, gross_kobo, line_discount_kobo, sale_discount_kobo, net_kobo, vat_status, vat_rate_bp,
    vat_kobo, price_in_force_kobo)
  SELECT id, t, s, till, sale_id, j, product_id, 'piece', 1000, 1000, 1000, 50000, 'retail', 50000, 0, 0, 50000, 'standard', 750, 3488, 50000
    FROM ml, me ORDER BY at;
INSERT INTO mart_sale_payments (id, tenant_id, station_id, till_session_id, sale_id, method, amount_kobo)
  SELECT pg_temp.u7(at), t, s, till, id, method, many * 50000 FROM ms, me ORDER BY at;
INSERT INTO till_closings (id, tenant_id, station_id, till_session_id, attempt, cash_sales_kobo, cash_refunds_kobo, petty_cash_kobo,
    opening_float_kobo, card_kobo, transfer_kobo, expected_cash_kobo, declared_cash_kobo, variance_kobo, band, closed_at, created_by, device_id, received_at)
  SELECT pg_temp.u7(ti.at + interval '6 hours'), t, s, ti.id, 1, x.cash, 0, 0, 1000000, x.card, x.transfer, x.cash + 1000000, x.cash + 1000000, 0, 'automatic',
         ti.at + interval '6 hours', who, device, ti.at + interval '6 hours'
    FROM me, ti JOIN (SELECT till, sum(many * 50000) FILTER (WHERE method = 'cash') AS cash, sum(many * 50000) FILTER (WHERE method = 'card') AS card,
                         sum(many * 50000) FILTER (WHERE method = 'transfer') AS transfer FROM ms GROUP BY till) x ON x.till = ti.id ORDER BY at;
INSERT INTO stock_ledger (tenant_id, station_id, product_id, quantity_milli, entry_type, source_id, occurred_at, trading_day, created_at)
  SELECT t, s, product_id, -1000, 'sale', id, at, day, at FROM ml, me ORDER BY at;

-- Goods come in every week: a tenth of the items, so each is bought again every ten weeks.
CREATE TEMP TABLE gr ON COMMIT DROP AS
  SELECT pg_temp.u7(at) AS id, d, day, at FROM (SELECT d, today - d AS day, (today - d + time '07:30') AT TIME ZONE 'Africa/Lagos' AS at
    FROM me, generate_series(1, me.days) d WHERE d % 7 = 0 OR d = me.days) x;
INSERT INTO goods_receipts (id, tenant_id, station_id, supplier_id, supplier_invoice_no, status, received_at, trading_day, received_by, created_at)
  SELECT gr.id, t, s, (SELECT min(id::text)::uuid FROM suppliers WHERE tenant_id = t), 'INV-' || n || '-' || d, 'posted', at, day,
         (SELECT user_id FROM staff WHERE role = 'storekeeper'), at FROM gr, me ORDER BY at;
CREATE TEMP TABLE gl ON COMMIT DROP AS
  SELECT pg_temp.u7(gr.at) AS id, gr.id AS receipt_id, gr.at, gr.day, goods.id AS product_id, 30000 + (gr.d % 9) * 100 AS cost,
         row_number() OVER (PARTITION BY gr.id ORDER BY goods.k) AS line_no,
         CASE WHEN gr.d = me.days THEN 20000 ELSE 10000 END AS milli
    FROM me, gr JOIN goods ON gr.d = (SELECT days FROM me) OR goods.k % 10 = (gr.d / 7) % 10;
ANALYZE gl;
INSERT INTO goods_receipt_lines (id, tenant_id, station_id, receipt_id, line_no, product_id, unit_name, factor_milli, quantity_milli,
    base_quantity_milli, unit_cost_kobo, cost_millikobo)
  SELECT id, t, s, receipt_id, line_no, product_id, 'piece', 1000, milli, milli, cost, cost * 1000 FROM gl, me;
INSERT INTO stock_ledger (tenant_id, station_id, product_id, quantity_milli, entry_type, source_id, occurred_at, trading_day, created_at)
  SELECT t, s, product_id, milli, 'receipt', id, at, day, at FROM gl, me ORDER BY at;

-- Two expenses a day.
CREATE TEMP TABLE ex ON COMMIT DROP AS
  SELECT pg_temp.u7(w.at) AS id, d, i, today - d AS day, w.at FROM me, generate_series(1, me.days) d, generate_series(0, 1) i
    CROSS JOIN LATERAL (SELECT (today - d + time '11:00' + i * interval '3 hours') AT TIME ZONE 'Africa/Lagos' AS at) w;
ANALYZE ex;
INSERT INTO expenses (id, tenant_id, station_id, category_id, amount_kobo, payee, source, spent_on, made_at, trading_day, limit_kobo, created_by, device_id, received_at, off_device_at)
  SELECT ex.id, t, s, (SELECT id FROM expense_categories c WHERE c.tenant_id = t ORDER BY name OFFSET (d + i) % 5 LIMIT 1), 250000 + d * 100, 'NEPA', 'bank_transfer',
         day, at, day, 5000000, (SELECT user_id FROM staff WHERE role = 'station_manager'), (SELECT id FROM dev WHERE nth = 1), at, at + interval '3 days'
    FROM ex, me ORDER BY at;
INSERT INTO expense_decisions (id, tenant_id, station_id, expense_id, step, decision, decided_by, decided_at, received_at)
  SELECT gen_random_uuid(), t, s, ex.id, 1, 'auto_approved', (SELECT user_id FROM staff WHERE role = 'station_manager'), at, at FROM ex, me;

-- The journal of uploads keeps every record a phone sent, with its content; the audit log keeps who did what.
CREATE TEMP TABLE up ON COMMIT DROP AS
  SELECT id, 'fuel_sales' AS tbl, at, device, who, jsonb_build_object('shift_id', shift_id, 'nozzle_id', nozzle_id, 'product_id', product_id, 'entered_as', 'litres',
      'quantity_milli', (l * 1000)::text, 'unit_price_kobo', price::text, 'amount_kobo', (l * price)::text, 'method', method) AS data FROM fs
  UNION ALL SELECT ms.id, 'mart_sales', ms.at, device, who, jsonb_build_object('till_session_id', till, 'receipt_seq', i, 'total_kobo', (many * 50000)::text,
      'vat_kobo', (many * 3488)::text, 'payments', jsonb_build_array(jsonb_build_object('method', method, 'amount_kobo', (many * 50000)::text))::text,
      'lines', (SELECT jsonb_agg(jsonb_build_object('id', ml.id, 'product_id', product_id, 'quantity_milli', '1000', 'unit_price_kobo', '50000', 'price_source', 'retail',
        'line_discount_kobo', '0', 'net_kobo', '50000', 'vat_rate_bp', 750))::text FROM ml WHERE ml.sale_id = ms.id)) FROM ms
  UNION ALL SELECT id, 'shifts', at, device, who, jsonb_build_object('attendant_id', who, 'mode', 'per_transaction', 'nozzles', repeat('x', 400)) FROM sh
  UNION ALL SELECT closing, 'shift_closings', at + interval '4 hours 30 minutes', device, who, jsonb_build_object('shift_id', id, 'nozzles', repeat('x', 500)) FROM sh WHERE d > 0
  UNION ALL SELECT id, 'till_sessions', at, device, who, jsonb_build_object('opening_float_kobo', '1000000') FROM ti
  UNION ALL SELECT dips.id, 'dips', dipped_at, device_id, created_by, jsonb_build_object('tank_id', tank_id, 'purpose', purpose, 'dip_mm', dip_mm) FROM dips, me WHERE dips.tenant_id = t AND dips.station_id = s
  UNION ALL SELECT id, 'deliveries', at, device, mgr, jsonb_build_object('product_id', product_id, 'tanks', repeat('x', 300)) FROM dl;
ANALYZE up;
INSERT INTO sync_uploads (tenant_id, device_id, op_id, op, table_name, record_id, payload, client_created_at, user_id, status, received_at, created_by)
  SELECT t, device, md5(id::text || tbl), 'PUT', tbl, id::text, data, at, who, 'applied', at + interval '5 seconds', who FROM up, me ORDER BY at;
INSERT INTO audit_log (tenant_id, user_id, device_id, station_id, action, entity_type, entity_id, after, server_at, device_at)
  SELECT t, who, device, s, CASE tbl WHEN 'shifts' THEN 'shift.open' WHEN 'shift_closings' THEN 'shift.close' WHEN 'till_sessions' THEN 'till.open'
      WHEN 'dips' THEN 'dip.record' ELSE 'delivery.receive' END, tbl, id::text, data, at + interval '5 seconds', at
    FROM up, me WHERE tbl NOT IN ('fuel_sales', 'mart_sales') ORDER BY at;
INSERT INTO notifications (id, tenant_id, user_id, type, station_id, entity_type, entity_id, params, in_app, dedupe_key, created_at)
  SELECT gen_random_uuid(), t, staff.user_id, 'variance_above_tier2', s, 'shift', sh.id, '{"station":"Station","amount":"5000"}', true, 'cash:' || sh.id || staff.user_id, at
    FROM sh, me, staff WHERE staff.role IN ('owner', 'station_manager') AND sh.d > 0;
