// The till's own SQL (till-store.ts), run in node:sqlite on the app's schema laid out as PowerSync lays it
// out: views over JSON rows. The screen tests use a store in memory; these check what that store stands for.
import { localDb, type LocalDb } from '../testing/local-db';
import { sqliteTillStore, type TillSnapshot } from './till-store';

jest.mock('@powersync/react-native', () => jest.requireActual('../testing/powersync-shim'));

// Loaded after the mock above is in place.
const { schema } = jest.requireActual<typeof import('../sync/powersync')>('../sync/powersync');

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(1);
const TILL = uuid(2);
const SHIFT = uuid(3);
const BREAD = uuid(10);
const WATER = uuid(11);
const WATER_PACK = uuid(12);

/** Lets the reads a change started finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** One read of the till by a store just opened: its snapshot, time and number of statements. */
async function readOnce(local: LocalDb) {
  const before = local.statements();
  const started = performance.now();
  const snapshot = await new Promise<TillSnapshot>((resolve) => {
    const stop = sqliteTillStore(local.db).watch((next) => {
      stop();
      resolve(next);
    });
  });
  return { snapshot, ms: performance.now() - started, statements: local.statements() - before };
}

function open(): { local: LocalDb; latest: () => TillSnapshot; stop: () => void } {
  const local = localDb(schema);
  local.put('stations', STATION, { name: 'Ikeja', recording_mode: 'per_transaction' });
  local.put('till_sessions', TILL, {
    station_id: STATION,
    cashier_id: uuid(4),
    opening_float_kobo: '500000',
    status: 'open',
    opened_at: '2026-12-27T07:00:00.000Z',
  });
  local.put('products', BREAD, {
    kind: 'mart',
    name: 'Bread',
    unit: 'piece',
    vat_status: 'standard',
  });
  local.put('products', WATER, {
    kind: 'mart',
    name: 'Water 50cl',
    unit: 'bottle',
    vat_status: 'standard',
  });
  local.put('mart_products', BREAD, { forecourt: 1 });
  local.put('mart_products', WATER, { forecourt: 0 });
  local.put('product_units', WATER_PACK, {
    product_id: WATER,
    name: 'Pack of 12',
    factor_milli: 12000,
  });
  local.put('barcodes', uuid(13), { product_id: BREAD, code: '5000001' });
  let snapshot: TillSnapshot | null = null;
  const stop = sqliteTillStore(local.db).watch((next) => {
    snapshot = next;
  });
  return {
    local,
    latest: () => {
      if (!snapshot) throw new Error('The till has not read yet');
      return snapshot;
    },
    stop,
  };
}

describe('the till reads the phone database', () => {
  it('POS-02 POS-04 a catalogue change reaches an open till at once, with the same number of rows', async () => {
    const { local, latest, stop } = open();
    await settle();
    const first = latest().catalogue;
    expect(first.item(BREAD, null)?.name).toBe('Bread');

    // Each change keeps the count of every table and its highest id: the old key missed all of them.
    local.put('products', BREAD, {
      kind: 'mart',
      name: 'Agege bread',
      unit: 'piece',
      vat_status: 'standard',
    });
    await settle();
    expect(latest().catalogue.item(BREAD, null)?.name).toBe('Agege bread');

    local.put('products', WATER, {
      kind: 'mart',
      name: 'Water 50cl',
      unit: 'bottle',
      vat_status: 'exempt',
    });
    await settle();
    expect(latest().catalogue.item(WATER, null)?.vatStatus).toBe('exempt');

    local.put('product_units', WATER_PACK, {
      product_id: WATER,
      name: 'Pack of 24',
      factor_milli: 24000,
    });
    await settle();
    expect(latest().catalogue.item(WATER, WATER_PACK)).toMatchObject({
      unitName: 'Pack of 24',
      factorMilli: 24000n,
    });

    local.put('barcodes', uuid(13), { product_id: WATER, code: '5000001' });
    await settle();
    expect(latest().catalogue.byBarcode('5000001')?.productId).toBe(WATER);

    local.put('mart_products', BREAD, { forecourt: 0 });
    local.put('mart_products', WATER, { forecourt: 1 });
    await settle();
    expect(latest().catalogue.item(BREAD, null)?.forecourt).toBe(false);
    expect(latest().catalogue.item(WATER, null)?.forecourt).toBe(true);

    local.put('products', BREAD, {
      kind: 'mart',
      name: 'Agege bread',
      unit: 'piece',
      vat_status: 'standard',
      archived_at: '2026-12-27T08:00:00.000Z',
    });
    await settle();
    expect(latest().catalogue.item(BREAD, null)).toBeNull();
    expect(latest().catalogue.byBarcode('5000001')?.productId).toBe(WATER);
    expect(latest().catalogue.items.map((item) => item.productId)).toEqual([WATER]);
    stop();
  });

  it('POS-02 a sale does not build the catalogue again', async () => {
    const { local, latest, stop } = open();
    await settle();
    const catalogue = latest().catalogue;
    local.put('mart_sales', uuid(20), {
      till_session_id: TILL,
      receipt_no: 'IKJ-01-000001',
      total_kobo: '50000',
      sold_at: '2026-12-27T08:00:00.000Z',
    });
    local.queue('PUT', 'mart_sales', uuid(20));
    await settle();
    expect(latest().sales).toHaveLength(1);
    expect(latest().catalogue).toBe(catalogue);
    stop();
  });

  it('POS-14 600 sales waiting to upload: each shows as pending, in reads that do not grow with them', async () => {
    const { local, stop } = open();
    await settle();
    stop();
    const quiet = await readOnce(local);
    const SALES = 600;
    for (let n = 0; n < SALES; n += 1) {
      const id = uuid(1000 + n);
      local.put('mart_sales', id, {
        till_session_id: TILL,
        receipt_no: `IKJ-01-${String(n + 1).padStart(6, '0')}`,
        total_kobo: '50000',
        sold_at: new Date(Date.UTC(2026, 11, 27, 8, 0, n)).toISOString(),
        lines: JSON.stringify([{ product_id: BREAD, quantity_milli: '1000' }]),
        payments: JSON.stringify([{ method: 'cash', amount_kobo: '50000' }]),
      });
      local.queue('PUT', 'mart_sales', id, { receipt_no: `IKJ-01-${n}`, till_session_id: TILL });
      local.queue('PUT', 'mart_sale_payments', uuid(3000 + n), { sale_id: id, method: 'cash' });
    }
    // One sale more, synced: not pending.
    local.put('mart_sales', uuid(5000), {
      till_session_id: TILL,
      receipt_no: 'IKJ-01-009999',
      total_kobo: '50000',
      sold_at: '2026-12-27T07:30:00.000Z',
    });

    const { snapshot, ms, statements } = await readOnce(local);
    console.log(
      `POS-14 ${SALES} unsent sales: one read of the till ${ms.toFixed(1)} ms, ${statements} statements (${quiet.ms.toFixed(1)} ms with none)`,
    );

    expect(snapshot.sales).toHaveLength(SALES + 1);
    expect(snapshot.sales.filter((sale) => sale.pending)).toHaveLength(SALES);
    expect(snapshot.sales.find((sale) => sale.id === uuid(5000))?.pending).toBe(false);
    // The same statements as with no sales at all: the queue is read once, not searched for each sale.
    expect(statements).toBe(quiet.statements);
    expect(ms).toBeLessThan(1500);
  });

  it('POS-06 POS-09 a fuel sale is used by a sale not voided: a void gives it back, a return does not', async () => {
    const { local, latest, stop } = open();
    local.put('shifts', SHIFT, {
      station_id: STATION,
      mode: 'per_transaction',
      trading_day: '2026-12-27',
    });
    const fuel = [uuid(30), uuid(31), uuid(32), uuid(33)] as const;
    fuel.forEach((id, n) =>
      local.put('fuel_sales', id, {
        station_id: STATION,
        shift_id: SHIFT,
        amount_kobo: '1000000',
        sold_at: new Date(Date.UTC(2026, 11, 27, 8, n)).toISOString(),
      }),
    );
    // A sale the server has: its lines came down.
    local.put('mart_sales', uuid(40), { till_session_id: TILL, receipt_no: 'IKJ-01-000001' });
    local.put('mart_sale_lines', uuid(41), { sale_id: uuid(40), fuel_sale_id: fuel[0] });
    // A sale of this phone not uploaded yet: only its own lines say so.
    local.put('mart_sales', uuid(42), {
      till_session_id: TILL,
      receipt_no: 'IKJ-01-000002',
      lines: JSON.stringify([{ product_id: BREAD, fuel_sale_id: fuel[1] }]),
    });
    // A sale voided here: its fuel sale may give the free item again.
    local.put('mart_sales', uuid(43), {
      till_session_id: TILL,
      receipt_no: 'IKJ-01-000003',
      lines: JSON.stringify([{ product_id: BREAD, fuel_sale_id: fuel[2] }]),
    });
    local.put('mart_sale_voids', uuid(44), { sale_id: uuid(43), reason: 'wrong_item' });
    // A sale returned: the free item was given, so the fuel sale stays used.
    local.put('mart_sales', uuid(45), { till_session_id: TILL, receipt_no: 'IKJ-01-000004' });
    local.put('mart_sale_lines', uuid(46), { sale_id: uuid(45), fuel_sale_id: fuel[3] });
    local.put('mart_returns', uuid(47), { sale_id: uuid(45), refund_kobo: '0' });
    await settle();

    const used = Object.fromEntries(latest().fuelSales.map((sale) => [sale.id, sale.used]));
    expect(used).toEqual({ [fuel[0]]: true, [fuel[1]]: true, [fuel[2]]: false, [fuel[3]]: true });
    stop();
  });

  it('POS-12 a shift closed by a sync (a manager closed it elsewhere) leaves the shifts still open', async () => {
    const { local, latest, stop } = open();
    const other = uuid(5);
    local.put('shifts', SHIFT, { station_id: STATION, mode: 'totals', status: 'open' });
    local.put('shifts', other, { station_id: STATION, mode: 'totals', status: 'open' });
    await settle();
    expect([...latest().openShiftIds].sort()).toEqual([SHIFT, other].sort());
    local.put('shifts', SHIFT, { station_id: STATION, mode: 'totals', status: 'closed' });
    await settle();
    expect(latest().openShiftIds).toEqual([other]);
    stop();
  });
});
