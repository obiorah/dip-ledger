// PLT-01 cross-tenant suite for the mart till (POS-01 to POS-14), the stock ledger (INV-01), suppliers and
// purchase orders (INV-02, INV-11), receipts (INV-03, INV-04), counts (INV-05, INV-06) and supplier
// invoices and payments (INV-12). The
// tables whose rows never change, or change only in a few columns, are append-only for the battery:
// app_user's UPDATE of tenant_id and its DELETE are both refused.
import { randomUUID } from 'node:crypto';
import type { AdminClient } from '@dip-ledger/db/testing';
import type { TableFixture, TenantRefs } from './fixtures.js';

/** A closed till with a sale, its line, a return and a closing (POS-01, POS-08, POS-09, POS-11). */
export interface MartRefs {
  tillSessionId: string;
  martSaleId: string;
  martSaleLineId: string;
  martReturnId: string;
  tillClosingId: string;
  /** A supplier and a draft order to it (INV-02, INV-11). */
  supplierId: string;
  purchaseOrderId: string;
  goodsReceiptId: string;
  /** INV-05: a count with no item rows (the battery adds them) and one whose item is already there. */
  stockCountId: string;
  countedStockCountId: string;
  /** INV-10: a second station, a transfer to it with one line, and that transfer's arrival. */
  secondStationId: string;
  stockTransferId: string;
  stockTransferLineId: string;
  stockTransferArrivalId: string;
  /** A transfer still on the way, for the battery's own arrival row. */
  arrivableTransferId: string;
  /** INV-12: an invoice of the supplier (no receipts yet) and a payment to it (no allocations yet). */
  supplierInvoiceId: string;
  supplierPaymentId: string;
}

function mart(refs: TenantRefs | undefined): TenantRefs & { mart: MartRefs } {
  if (!refs?.mart) throw new Error('This fixture needs the mart refs from createMartRefs');
  return refs as TenantRefs & { mart: MartRefs };
}

const DAY = '2026-12-19';

const supplierRow = (tenantId: string, refs: TenantRefs, id: string) => ({
  id,
  tenant_id: tenantId,
  name: `Battery supplier ${id}`,
  created_by: refs.userId,
});

const purchaseOrderRow = (tenantId: string, refs: TenantRefs & { mart: MartRefs }, id: string) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  supplier_id: refs.mart.supplierId,
  order_no: Math.floor(Math.random() * 1_000_000_000) + 1,
  created_by: refs.userId,
});

const goodsReceiptRow = (tenantId: string, refs: TenantRefs & { mart: MartRefs }, id: string) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  supplier_id: refs.mart.supplierId,
  status: 'posted',
  received_at: '2026-12-19T09:00:00Z',
  trading_day: DAY,
  received_by: refs.userId,
});

const supplierInvoiceRow = (
  tenantId: string,
  refs: TenantRefs & { mart: MartRefs },
  id: string,
) => ({
  id,
  tenant_id: tenantId,
  supplier_id: refs.mart.supplierId,
  invoice_no: `INV-${id}`,
  invoice_date: DAY,
  due_on: '2027-01-18',
  amount_kobo: '300000',
  created_by: refs.userId,
});

const supplierPaymentRow = (
  tenantId: string,
  refs: TenantRefs & { mart: MartRefs },
  id: string,
) => ({
  id,
  tenant_id: tenantId,
  supplier_id: refs.mart.supplierId,
  paid_on: DAY,
  method: 'transfer',
  amount_kobo: '100000',
  created_by: refs.userId,
});

const stockCountRow = (tenantId: string, refs: TenantRefs, id: string) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  kind: 'cycle',
  status: 'open',
  started_at: '2026-12-19T08:00:00Z',
  started_by: refs.userId,
  trading_day: DAY,
});

const stockCountItemRow = (tenantId: string, refs: TenantRefs, countId: string) => ({
  tenant_id: tenantId,
  station_id: refs.stationId,
  count_id: countId,
  product_id: refs.itemId,
  start_on_hand_milli: '5000',
});

const stockTransferRow = (tenantId: string, refs: TenantRefs & { mart: MartRefs }, id: string) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  to_station_id: refs.mart.secondStationId,
  status: 'sent',
  sent_at: '2026-12-19T10:00:00Z',
  sent_by: refs.userId,
  trading_day: DAY,
});

const stockTransferLineRow = (
  tenantId: string,
  refs: TenantRefs & { mart: MartRefs },
  transferId: string,
  id: string = randomUUID(),
) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  transfer_id: transferId,
  line_no: 1,
  product_id: refs.itemId,
  quantity_milli: '6000',
});

const stockTransferArrivalRow = (
  tenantId: string,
  refs: TenantRefs & { mart: MartRefs },
  transferId: string,
  id: string,
) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.mart.secondStationId,
  transfer_id: transferId,
  arrived_at: '2026-12-19T12:00:00Z',
  received_by: refs.userId,
  trading_day: DAY,
});

const stockTransferTakeBackRow = (
  tenantId: string,
  refs: TenantRefs & { mart: MartRefs },
  transferId: string,
) => ({
  id: randomUUID(),
  tenant_id: tenantId,
  station_id: refs.stationId,
  transfer_id: transferId,
  reason: 'Sent by mistake',
  taken_back_at: '2026-12-19T11:00:00Z',
  taken_back_by: refs.userId,
  trading_day: DAY,
});

const tillRow = (tenantId: string, refs: TenantRefs, id: string) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  cashier_id: refs.userId,
  opening_float_kobo: '500000',
  status: 'closed',
  opened_at: '2026-12-19T07:00:00Z',
  trading_day: DAY,
  created_by: refs.userId,
  device_id: refs.deviceId,
});

const martSaleRow = (tenantId: string, refs: TenantRefs & { mart: MartRefs }, id: string) => {
  const seq = Math.floor(Math.random() * 1_000_000_000) + 1;
  return {
    id,
    tenant_id: tenantId,
    station_id: refs.stationId,
    till_session_id: refs.mart.tillSessionId,
    receipt_no: `REF-1-${seq}`,
    receipt_seq: seq,
    gross_kobo: '35000',
    discount_kobo: '0',
    total_kobo: '35000',
    vat_kobo: '2442',
    sold_at: '2026-12-19T09:00:00Z',
    trading_day: DAY,
    created_by: refs.userId,
    device_id: refs.deviceId,
  };
};

const martLineRow = (
  tenantId: string,
  refs: TenantRefs & { mart: MartRefs },
  id: string,
  line_no: number,
) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  till_session_id: refs.mart.tillSessionId,
  sale_id: refs.mart.martSaleId,
  line_no,
  product_id: refs.itemId,
  unit_name: 'piece',
  factor_milli: '1000',
  quantity_milli: '1000',
  base_quantity_milli: '1000',
  unit_price_kobo: '35000',
  price_source: 'retail',
  gross_kobo: '35000',
  line_discount_kobo: '0',
  sale_discount_kobo: '0',
  net_kobo: '35000',
  vat_status: 'standard',
  vat_rate_bp: 750,
  vat_kobo: '2442',
});

const martReturnRow = (tenantId: string, refs: TenantRefs & { mart: MartRefs }, id: string) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  till_session_id: refs.mart.tillSessionId,
  sale_id: refs.mart.martSaleId,
  reason: 'faulty',
  refund_method: 'cash',
  refund_kobo: '35000',
  vat_kobo: '2442',
  created_by: refs.userId,
  returned_at: '2026-12-19T10:00:00Z',
  trading_day: DAY,
  device_id: refs.deviceId,
});

const tillClosingRow = (
  tenantId: string,
  refs: TenantRefs & { mart: MartRefs },
  id: string,
  attempt: number,
) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  till_session_id: refs.mart.tillSessionId,
  attempt,
  cash_sales_kobo: '35000',
  cash_refunds_kobo: '35000',
  petty_cash_kobo: '0',
  opening_float_kobo: '500000',
  card_kobo: '0',
  transfer_kobo: '0',
  expected_cash_kobo: '500000',
  declared_cash_kobo: '400000',
  variance_kobo: '-100000',
  band: 'manager',
  closed_at: '2026-12-19T18:00:00Z',
  created_by: refs.userId,
  device_id: refs.deviceId,
});

export const MART_FIXTURES: Record<string, TableFixture> = {
  till_sessions: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => tillRow(tenantId, mart(refs), randomUUID()),
  },
  mart_sales: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => martSaleRow(tenantId, mart(refs), randomUUID()),
  },
  mart_sale_lines: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => martLineRow(tenantId, mart(refs), randomUUID(), 2),
  },
  mart_sale_payments: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      till_session_id: mart(refs).mart.tillSessionId,
      sale_id: mart(refs).mart.martSaleId,
      method: 'cash',
      amount_kobo: '35000',
      tendered_kobo: '50000',
      change_kobo: '15000',
    }),
  },
  mart_sale_voids: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      till_session_id: mart(refs).mart.tillSessionId,
      // At most one void per sale: the battery inserts one row per tenant.
      sale_id: mart(refs).mart.martSaleId,
      reason: 'mistake',
      created_by: mart(refs).userId,
      voided_at: '2026-12-19T09:05:00Z',
      device_id: mart(refs).deviceId,
    }),
  },
  mart_returns: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => martReturnRow(tenantId, mart(refs), randomUUID()),
  },
  mart_return_lines: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      till_session_id: mart(refs).mart.tillSessionId,
      return_id: mart(refs).mart.martReturnId,
      sale_line_id: mart(refs).mart.martSaleLineId,
      product_id: mart(refs).itemId,
      quantity_milli: '1000',
      base_quantity_milli: '1000',
      refund_kobo: '35000',
      vat_kobo: '2442',
      condition: 'saleable',
    }),
  },
  till_closings: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => tillClosingRow(tenantId, mart(refs), randomUUID(), 2),
  },
  till_terminal_totals: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      till_session_id: mart(refs).mart.tillSessionId,
      label: 'POS 2',
      total_kobo: '100',
      entered_at: '2026-12-19T09:00:00Z',
      created_by: mart(refs).userId,
    }),
  },
  till_decisions: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      till_session_id: mart(refs).mart.tillSessionId,
      closing_id: mart(refs).mart.tillClosingId,
      decision: 'accept',
      comment: 'Battery',
      decided_by: mart(refs).userId,
      decided_at: '2026-12-19T18:05:00Z',
    }),
  },
  stock_ledger: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      product_id: mart(refs).itemId,
      quantity_milli: '-1000',
      entry_type: 'sale',
      source_id: randomUUID(),
      occurred_at: '2026-12-19T09:00:00Z',
      trading_day: DAY,
    }),
  },
  // ADR 0023: app_user keeps these up to date, and never takes a row away.
  stock_positions: {
    column: 'tenant_id',
    noDelete: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: mart(refs).mart.secondStationId,
      product_id: mart(refs).fuelProductId,
    }),
  },
  stock_entry_positions: {
    column: 'tenant_id',
    noDelete: true,
    values: (tenantId, refs) => ({
      entry_id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      product_id: mart(refs).itemId,
      counts_at: '2026-12-19T09:00:00Z',
      tie_rank: 1,
      on_hand_milli: '-1000',
      happened: true,
      revalued_kobo: '0',
    }),
  },
  quick_keys: {
    column: 'tenant_id',
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      page: 1,
      position: 1,
      product_id: mart(refs).itemId,
      created_by: mart(refs).userId,
    }),
  },
  promotions: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      kind: 'buy_x_get_y',
      name: 'Battery promotion',
      product_id: mart(refs).itemId,
      buy_quantity_milli: '2000',
      free_product_id: mart(refs).itemId,
      free_quantity_milli: '1000',
      starts_at: '2026-12-19T00:00:00Z',
      ends_at: '2026-12-26T00:00:00Z',
      created_by: mart(refs).userId,
    }),
  },
  suppliers: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => supplierRow(tenantId, mart(refs), randomUUID()),
  },
  purchase_orders: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => purchaseOrderRow(tenantId, mart(refs), randomUUID()),
  },
  purchase_order_lines: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      order_id: mart(refs).mart.purchaseOrderId,
      line_no: Math.floor(Math.random() * 1_000_000_000) + 1,
      product_id: mart(refs).itemId,
      unit_name: 'piece',
      factor_milli: '1000',
      quantity_milli: '12000',
      unit_cost_kobo: '25000',
    }),
  },
  purchase_order_emails: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      order_id: mart(refs).mart.purchaseOrderId,
      email: 'battery@example.com',
      created_by: mart(refs).userId,
    }),
  },
  goods_receipts: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => goodsReceiptRow(tenantId, mart(refs), randomUUID()),
  },
  goods_receipt_lines: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      receipt_id: mart(refs).mart.goodsReceiptId,
      line_no: Math.floor(Math.random() * 1_000_000_000) + 1,
      product_id: mart(refs).itemId,
      unit_name: 'piece',
      factor_milli: '1000',
      quantity_milli: '12000',
      base_quantity_milli: '12000',
      unit_cost_kobo: '25000',
      cost_millikobo: '25000000',
    }),
  },
  stock_counts: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => stockCountRow(tenantId, mart(refs), randomUUID()),
  },
  stock_count_items: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) =>
      stockCountItemRow(tenantId, mart(refs), mart(refs).mart.stockCountId),
  },
  stock_count_entries: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      count_id: mart(refs).mart.countedStockCountId,
      product_id: mart(refs).itemId,
      round: 1,
      counted_milli: '4000',
      counted_at: '2026-12-19T08:30:00Z',
      counted_by: mart(refs).userId,
    }),
  },
  stock_count_lines: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      count_id: mart(refs).mart.countedStockCountId,
      product_id: mart(refs).itemId,
      counted_milli: '4000',
      counted_at: '2026-12-19T08:30:00Z',
      system_milli: '5000',
      difference_milli: '-1000',
    }),
  },
  stock_adjustment_settings: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      limit_kobo: '2000000',
      set_by: mart(refs).userId,
    }),
  },
  stock_write_offs: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      product_id: mart(refs).itemId,
      quantity_milli: '1000',
      reason: 'damaged',
      status: 'pending_approval',
      requested_at: '2026-12-19T09:00:00Z',
      requested_by: mart(refs).userId,
      trading_day: '2026-12-19',
      limit_kobo: '2000000',
    }),
  },
  stock_drum_openings: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      product_id: mart(refs).itemId,
      drums_milli: '1000',
      into_product_id: mart(refs).fuelProductId,
      litres_milli: '208000',
      opened_at: '2026-12-19T09:00:00Z',
      opened_by: mart(refs).userId,
      trading_day: '2026-12-19',
    }),
  },
  stock_transfers: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => stockTransferRow(tenantId, mart(refs), randomUUID()),
  },
  stock_transfer_lines: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      ...stockTransferLineRow(tenantId, mart(refs), mart(refs).mart.stockTransferId),
      line_no: Math.floor(Math.random() * 1_000_000_000) + 1,
      product_id: mart(refs).fuelProductId,
    }),
  },
  stock_transfer_arrivals: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) =>
      stockTransferArrivalRow(
        tenantId,
        mart(refs),
        mart(refs).mart.arrivableTransferId,
        randomUUID(),
      ),
  },
  stock_transfer_take_backs: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) =>
      stockTransferTakeBackRow(tenantId, mart(refs), mart(refs).mart.stockTransferId),
  },
  stock_transfer_arrival_lines: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).mart.secondStationId,
      arrival_id: mart(refs).mart.stockTransferArrivalId,
      transfer_line_id: mart(refs).mart.stockTransferLineId,
      product_id: mart(refs).itemId,
      received_milli: '6000',
    }),
  },
  supplier_invoices: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => supplierInvoiceRow(tenantId, mart(refs), randomUUID()),
  },
  supplier_invoice_receipts: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      invoice_id: mart(refs).mart.supplierInvoiceId,
      station_id: mart(refs).stationId,
      receipt_id: mart(refs).mart.goodsReceiptId,
      amount_kobo: '300000',
    }),
  },
  supplier_invoice_charges: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      invoice_id: mart(refs).mart.supplierInvoiceId,
      line_no: 1,
      kind: 'delivery',
      amount_kobo: '5000',
      note: 'Battery van',
    }),
  },
  supplier_invoice_voids: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      invoice_id: mart(refs).mart.supplierInvoiceId,
      reason: 'Battery void',
      voided_by: mart(refs).userId,
    }),
  },
  supplier_payments: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => supplierPaymentRow(tenantId, mart(refs), randomUUID()),
  },
  supplier_payment_allocations: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      supplier_id: mart(refs).mart.supplierId,
      payment_id: mart(refs).mart.supplierPaymentId,
      invoice_id: mart(refs).mart.supplierInvoiceId,
      amount_kobo: '100000',
    }),
  },
  supplier_payment_reversals: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      payment_id: mart(refs).mart.supplierPaymentId,
      reason: 'Battery reversal',
      reversed_by: mart(refs).userId,
    }),
  },
  receipt_emails: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: mart(refs).stationId,
      sale_id: mart(refs).mart.martSaleId,
      email: 'battery@example.com',
      requested_at: '2026-12-19T09:01:00Z',
      created_by: mart(refs).userId,
    }),
  },
};

/** Creates the till rows the mart fixtures point at. Run as the superuser, after createRefs' own rows. */
export async function createMartRefs(admin: AdminClient, tenantId: string, refs: TenantRefs) {
  const ids: MartRefs = {
    tillSessionId: randomUUID(),
    martSaleId: randomUUID(),
    martSaleLineId: randomUUID(),
    martReturnId: randomUUID(),
    tillClosingId: randomUUID(),
    supplierId: randomUUID(),
    purchaseOrderId: randomUUID(),
    goodsReceiptId: randomUUID(),
    stockCountId: randomUUID(),
    countedStockCountId: randomUUID(),
    secondStationId: randomUUID(),
    stockTransferId: randomUUID(),
    stockTransferLineId: randomUUID(),
    stockTransferArrivalId: randomUUID(),
    arrivableTransferId: randomUUID(),
    supplierInvoiceId: randomUUID(),
    supplierPaymentId: randomUUID(),
  };
  const full = { ...refs, mart: ids };
  const insert = (table: string, row: Record<string, unknown>) =>
    admin.query(
      `INSERT INTO ${table} (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)})`,
      Object.values(row),
    );
  await insert('till_sessions', tillRow(tenantId, refs, ids.tillSessionId));
  await insert('mart_sales', martSaleRow(tenantId, full, ids.martSaleId));
  await insert('mart_sale_lines', martLineRow(tenantId, full, ids.martSaleLineId, 1));
  await insert('mart_returns', martReturnRow(tenantId, full, ids.martReturnId));
  await insert('till_closings', tillClosingRow(tenantId, full, ids.tillClosingId, 1));
  await insert('suppliers', supplierRow(tenantId, refs, ids.supplierId));
  await insert('purchase_orders', purchaseOrderRow(tenantId, full, ids.purchaseOrderId));
  await insert('goods_receipts', goodsReceiptRow(tenantId, full, ids.goodsReceiptId));
  await insert('stock_counts', stockCountRow(tenantId, refs, ids.stockCountId));
  await insert('stock_counts', stockCountRow(tenantId, refs, ids.countedStockCountId));
  await insert('stock_count_items', stockCountItemRow(tenantId, refs, ids.countedStockCountId));
  await insert('stations', { id: ids.secondStationId, tenant_id: tenantId, name: 'Ref shop 2' });
  await insert('stock_transfers', stockTransferRow(tenantId, full, ids.stockTransferId));
  await insert(
    'stock_transfer_lines',
    stockTransferLineRow(tenantId, full, ids.stockTransferId, ids.stockTransferLineId),
  );
  await insert(
    'stock_transfer_arrivals',
    stockTransferArrivalRow(tenantId, full, ids.stockTransferId, ids.stockTransferArrivalId),
  );
  await insert('stock_transfers', stockTransferRow(tenantId, full, ids.arrivableTransferId));
  await insert(
    'stock_transfer_take_backs',
    stockTransferTakeBackRow(tenantId, full, ids.arrivableTransferId),
  );
  await insert('supplier_invoices', supplierInvoiceRow(tenantId, full, ids.supplierInvoiceId));
  await insert('supplier_payments', supplierPaymentRow(tenantId, full, ids.supplierPaymentId));
  return ids;
}
