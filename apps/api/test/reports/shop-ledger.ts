// Shop goods received, sold and brought back at any minute of the past, for the report tests (till-world.ts).
import { randomUUID } from 'node:crypto';
import { expect, inject } from 'vitest';
import { createTenantDatabase, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import { tradingDayAt } from '../../src/forecourt/shifts/shift-records.js';
import { postStock, type StockEntry } from '../../src/mart/stock-ledger.js';
import { at, cash, line, put, rows, sale, type TillWorld } from '../mart/till-world.js';

export function shopLedger(t: TillWorld) {
  let db: TenantDatabase | undefined;
  const inTenant = <T>(work: (tx: TenantTx) => Promise<T>) =>
    (db ??= createTenantDatabase(inject('testDatabase').appUrl)).withTenant(
      { tenantId: t.world.tenantId, userId: null },
      work,
    );

  async function post(entries: Omit<StockEntry, 'tenantId' | 'tradingDay'>[]) {
    await inTenant(async (tx) => {
      const posted: StockEntry[] = [];
      for (const entry of entries)
        posted.push({
          ...entry,
          tenantId: t.world.tenantId,
          tradingDay: await tradingDayAt(tx, entry.occurredAt),
        });
      await postStock(tx, posted);
    });
  }

  /** Goods received at a cost for each base unit, in kobo. */
  async function receive(productId: string, units: number, costKobo: number, minute: number) {
    const { tenantId, stationId, owner } = t.world;
    const [lineId, receiptId] = [randomUUID(), randomUUID()];
    await rows(
      `WITH s AS (INSERT INTO suppliers (tenant_id, name, created_by) VALUES ($1, $3::text, $4) RETURNING id)
     INSERT INTO goods_receipts (id, tenant_id, station_id, supplier_id, status, received_at, trading_day, received_by)
     SELECT $3::uuid, $1, $2, s.id, 'posted', $5, $5::timestamptz::date, $4 FROM s`,
      [tenantId, stationId, receiptId, owner.userId, at(minute)],
    );
    await rows(
      `INSERT INTO goods_receipt_lines (id, tenant_id, station_id, receipt_id, line_no, product_id, unit_name,
         factor_milli, quantity_milli, base_quantity_milli, unit_cost_kobo, cost_millikobo)
     VALUES ($1, $2, $3, $4, 1, $5, 'piece', 1000, $6, $6, $7, $7::bigint * 1000)`,
      [lineId, tenantId, stationId, receiptId, productId, units * 1000, costKobo],
    );
    await post([
      {
        stationId,
        productId,
        quantityMilli: BigInt(units * 1000),
        entryType: 'receipt',
        sourceId: lineId,
        occurredAt: at(minute),
      },
    ]);
  }

  let seq = 0;
  /** Sells `units` of one item at its price; gives the sale and its line. */
  async function sell(tillId: string, productId: string, units: number, minute: number) {
    const price = productId === t.water ? 107500 : 120000;
    const sold = line(productId, String(units * 1000), String(price));
    const total = String(price * units);
    const made = await put('mart_sales', minute, sale(tillId, ++seq, [sold], [cash(total)], total));
    expect(made, made.reason).toMatchObject({ status: 'applied' });
    return { saleId: made.id, lineId: sold.id, productId, price, units };
  }
  async function takeBack(
    tillId: string,
    sold: Awaited<ReturnType<typeof sell>>,
    units: number,
    condition: 'saleable' | 'damaged',
    minute: number,
  ) {
    const made = await put('mart_returns', minute, {
      till_session_id: tillId,
      sale_id: sold.saleId,
      reason: 'faulty',
      note: null,
      refund_method: 'cash',
      refund_kobo: String(sold.price * units),
      approved_by: t.world.manager.userId,
      lines: JSON.stringify([
        {
          id: randomUUID(),
          sale_line_id: sold.lineId,
          quantity_milli: String(units * 1000),
          condition,
        },
      ]),
    });
    expect(made, made.reason).toMatchObject({ status: 'applied' });
  }

  return { inTenant, post, receive, sell, takeBack, close: () => db?.close() };
}
