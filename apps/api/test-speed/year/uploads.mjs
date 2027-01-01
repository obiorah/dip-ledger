/* global console, fetch, performance, process, URL */
// NFR-02, ADR 0028: 20 phones of 10 stations that come back at the same moment, each with 72 hours of work: nine shifts
// of 70 sales on a forecourt phone, six tills of 80 sales on a shop phone. Against a running API on the database of
// `pnpm db:seed-year`, in batches of 100 as the app sends them. Run `load.mjs people` beside it for the web.
//   node --env-file=<the year's settings> apps/api/test-speed/year/uploads.mjs [phones]
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const API = process.env.API_URL ?? 'http://localhost:4000';
const phones = Number(process.argv[2] ?? 20);
const HOUR = 3_600_000;

const u7 = (at) => {
  const hex =
    at.toString(16).padStart(12, '0') +
    '7' +
    randomBytes(2).toString('hex').slice(1) +
    'a' +
    randomBytes(8).toString('hex').slice(1);
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
};
const url = new URL(process.env.DATABASE_ADMIN_URL);
url.pathname = '/dip_ledger_year';
const db = new pg.Client({ connectionString: url.href });
await db.connect();
const rows = async (text, values) => (await db.query(text, values)).rows;
const [{ id: tenant }] = await rows(`SELECT id FROM tenants WHERE slug = 'year'`);
const stations = await rows(`SELECT id, code FROM stations WHERE tenant_id = $1 ORDER BY name`, [
  tenant,
]);
const goods = await rows(
  `SELECT id FROM products WHERE tenant_id = $1 AND kind = 'mart' ORDER BY name`,
  [tenant],
);

async function call(path, headers, body) {
  const at = performance.now();
  const response = await fetch(API + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${path}: ${text.slice(0, 300)}`);
  return { ms: performance.now() - at, body: JSON.parse(text) };
}

/** What a phone made in its 72 hours offline, oldest first. */
async function work(index, shop, userId, token) {
  const station = stations[index].id;
  const entries = [];
  const made = (table, id, at, data) =>
    entries.push({
      opId: id,
      op: 'PUT',
      table,
      id,
      data,
      createdAt: new Date(at).toISOString(),
      createdBy: userId,
    });
  const start = Date.now() - 72 * HOUR;
  if (shop) {
    const { mart: till } = (await call('/sync/token', { authorization: `Bearer ${token}` }, {}))
      .body;
    const { code } = stations[index];
    let seq = till.lastReceiptSeq ?? 0;
    for (let n = 0; n < 6; n += 1) {
      const open = start + n * 12 * HOUR;
      const id = u7(open);
      made('till_sessions', id, open, {
        cashier_id: userId,
        opening_float_kobo: '1000000',
        shift_id: null,
      });
      for (let i = 0; i < 80; i += 1) {
        const at = open + (i + 1) * 5 * 60_000;
        seq += 1;
        made('mart_sales', u7(at), at, {
          till_session_id: id,
          receipt_no: `${code}-${till.deviceCode}-${seq}`,
          receipt_seq: seq,
          sale_discount_kobo: '0',
          total_kobo: '100000',
          lines: JSON.stringify(
            [0, 1].map((j) => ({
              id: u7(at),
              product_id: goods[(n * 160 + i * 2 + j) % goods.length].id,
              quantity_milli: '1000',
              unit_price_kobo: '50000',
              price_source: 'retail',
              line_discount_kobo: '0',
            })),
          ),
          payments: JSON.stringify([
            { id: u7(at), method: i % 3 ? 'cash' : 'card', amount_kobo: '100000' },
          ]),
        });
      }
      made('till_closings', u7(open + 8 * HOUR), open + 8 * HOUR, {
        till_session_id: id,
        attempt: 1,
        declared_cash_kobo: String(1_000_000 + 53 * 100_000),
      });
    }
    return entries;
  }
  // The pumps nobody has open today.
  const nozzles = await rows(
    `SELECT n.id, n.meter_reading::text AS meter FROM nozzles n JOIN tanks t ON t.id = n.tank_id JOIN products p ON p.id = t.product_id
      WHERE n.station_id = $1 AND p.preset_key = 'PMS'
        AND NOT EXISTS (SELECT 1 FROM shift_nozzles s WHERE s.nozzle_id = n.id AND s.released_at IS NULL) ORDER BY n.id LIMIT 2`,
    [station],
  );
  let meters = nozzles.map(({ meter }) => Number(meter));
  for (let n = 0; n < 9; n += 1) {
    const open = start + n * 8 * HOUR;
    const id = u7(open);
    made('shifts', id, open, {
      attendant_id: userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify(
        nozzles.map((each, k) => ({
          nozzle_id: each.id,
          previous_meter: String(meters[k]),
          opening_meter: String(meters[k]),
        })),
      ),
    });
    for (let i = 0; i < 70; i += 1) {
      const at = open + (i + 1) * 6 * 60_000;
      made('fuel_sales', u7(at), at, {
        shift_id: id,
        nozzle_id: nozzles[i % 2].id,
        entered_as: 'litres',
        quantity_milli: '10000',
        unit_price_kobo: '95000',
        amount_kobo: '950000',
        method: ['cash', 'card', 'transfer', 'cash', 'cash'][i % 5],
        reference: i % 5 === 2 ? `T${i}` : null,
      });
    }
    meters = meters.map((meter) => meter + 350);
    const cash = String(42 * 950_000);
    made('shift_closings', u7(open + 7.5 * HOUR), open + 7.5 * HOUR, {
      shift_id: id,
      declared_cash_kobo: cash,
      expected_cash_kobo: cash,
      nozzles: JSON.stringify(
        nozzles.map((each, k) => ({ nozzle_id: each.id, closing_meter: String(meters[k]) })),
      ),
    });
  }
  return entries;
}

const ready = [];
for (let n = 0; n < phones; n += 1) {
  const index = Math.floor(n / 2);
  const shop = n % 2 === 1;
  const staffNumber = String(3 + index * 7 + (shop ? 4 : 2)).padStart(4, '0');
  const name = shop ? 'Shop' : 'Forecourt';
  const [device] = await rows(`SELECT id FROM devices WHERE station_id = $1 AND name = $2`, [
    stations[index].id,
    name,
  ]);
  const { body } = await call(
    '/device/sign-in',
    { 'x-device-credential': `${tenant}.${device.id}.year-${index}-${name}` },
    { staffNumber, pin: '1357' },
  );
  ready.push({ token: body.token, entries: await work(index, shop, body.userId, body.token) });
}
await db.end();

const batches = [];
const outcomes = new Map();
const began = performance.now();
const took = await Promise.all(
  ready.map(async ({ token, entries }) => {
    for (let at = 0; at < entries.length; at += 100) {
      const { ms, body } = await call(
        '/sync/upload',
        { authorization: `Bearer ${token}` },
        { entries: entries.slice(at, at + 100) },
      );
      batches.push(ms);
      for (const { status, code, reason } of body.results) {
        const key = [status, code, reason].filter(Boolean).join(' ');
        outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
      }
    }
    return performance.now() - began;
  }),
);
batches.sort((a, b) => a - b);
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const sent = ready.reduce((sum, { entries }) => sum + entries.length, 0);
console.log(
  `${phones} phones, ${sent} records: the first phone done in ${seconds(Math.min(...took))}, the last in ${seconds(Math.max(...took))} (${Math.round(sent / (Math.max(...took) / 1000))} records a second)`,
);
console.log(
  `a batch of 100: middle ${seconds(batches[Math.floor(batches.length / 2)])}, 95th ${seconds(batches[Math.ceil(batches.length * 0.95) - 1])}, slowest ${seconds(batches.at(-1))}`,
);
for (const [outcome, count] of outcomes) console.log(`${count}  ${outcome}`);
