import { useEffect, useState } from 'react';
import { baseQuantityMilli, purchaseOrderNumber } from '@dip-ledger/domain';
import { inOrder } from '../sync/in-order';
import type { WetStockDb } from '../wet-stock/wet-stock-store';
import { reportError } from '../error-reports';

// INV-02 to INV-07, INV-10: the shop stock screens' view of the device's database. It reads the synced tables itself;
// what it writes goes through the device outbox like every other record (StationApp's save).

export type StockDb = Pick<WetStockDb, 'getAll' | 'onChangeWithCallback'>;

export interface StockUnit {
  /** Null for the item's own unit. */
  id: string | null;
  name: string;
  factorMilli: bigint;
}

export interface StockItem {
  id: string;
  name: string;
  /** The base unit, such as `bottle`. */
  unit: string;
  /** INV-09: its batches and expiry dates are recorded. */
  trackExpiry: boolean;
  /** The base unit first, then its packs. */
  units: StockUnit[];
  /** Searched and shown as on the till: many items can share a name. */
  sku: string | null;
  barcodes: string[];
}

/**
 * INV-07, INV-11, INV-03: a stock picker finds an item as the till does, by part of its name or SKU, or by a
 * whole barcode.
 */
export function itemMatches(
  item: Pick<StockItem, 'name' | 'sku' | 'barcodes'>,
  search: string,
): boolean {
  const query = search.trim().toLowerCase();
  if (query === '') return true;
  return (
    item.name.toLowerCase().includes(query) ||
    (item.sku?.toLowerCase().includes(query) ?? false) ||
    item.barcodes.includes(search.trim())
  );
}

/** A picker's choice: the name, then the SKU that tells items of one name apart. */
export function itemTitle(item: Pick<StockItem, 'name' | 'sku'>): string {
  return item.sku ? `${item.name} · ${item.sku}` : item.name;
}

export interface OrderLineState {
  id: string;
  productId: string;
  productName: string;
  unitId: string | null;
  unitName: string;
  factorMilli: bigint;
  /** In thousandths of the line's unit. */
  quantityMilli: bigint;
  /** What one of the line's unit costs on the order, kobo. */
  unitCostKobo: bigint;
  /** INV-03, INV-04: received so far, in stock or waiting for approval, in base thousandths. */
  receivedBaseMilli: bigint;
}

export interface OrderState {
  id: string;
  number: string;
  supplierId: string;
  supplierName: string;
  status: string;
  expectedOn: string | null;
  lines: OrderLineState[];
}

export interface ReceiptState {
  id: string;
  supplierName: string;
  orderNumber: string | null;
  /** `posted`, `pending_approval`, `rejected` or `reversed`; the phone's guess until it syncs. */
  status: string;
  receivedAt: string;
  lineCount: number;
  /** Not yet uploaded. */
  pending: boolean;
}

/** INV-06: a figure this device holds: the counter's own, never another's (the sync rules send only those). */
export interface CountEntryState {
  id: string;
  round: number;
  /** In thousandths of the item's base unit. */
  countedMilli: bigint;
  countedAt: string;
  countedBy: string;
  /** On an opening count: the cost of one base unit typed, kobo, with VAT. */
  unitCostKobo: bigint | null;
  /** Not yet uploaded. */
  pending: boolean;
}

export interface CountItemState {
  productId: string;
  name: string;
  unit: string;
  barcodes: string[];
  entries: CountEntryState[];
  /**
   * INV-04, INV-05 (CTO, 29 Dec): goods of this item received at the station and waiting for approval, in
   * base thousandths. They are not in stock, so the counter is told not to count them.
   */
  waitingMilli: bigint;
  /**
   * INV-10 (CTO, 29 Dec): goods of this item sent to the station by another and not recorded as arrived, in
   * base thousandths. They are not in stock until their arrival is recorded, so they are not counted.
   */
  onTheWayMilli: bigint;
}

/** INV-05: a count open at this station. What the books say is not on the phone (blind, INV-06). */
export interface CountState {
  id: string;
  kind: 'full' | 'cycle';
  opening: boolean;
  doubleCount: boolean;
  categoryName: string | null;
  note: string | null;
  startedAt: string;
  items: CountItemState[];
}

/**
 * INV-07: a write-off this phone knows of: the station's waiting for approval, and this device's own until they
 * sync. One that posts at once leaves the phone once it syncs. Its value is not on the phone.
 */
export interface WriteOffState {
  id: string;
  productName: string;
  unit: string;
  /** In thousandths of the item's base unit. */
  quantityMilli: bigint;
  reason: string;
  note: string;
  /** `pending_approval` from the server; null for this phone's own until it syncs. */
  status: string | null;
  requestedAt: string;
  requestedBy: string;
  /** Not yet uploaded. */
  pending: boolean;
}

export interface TransferLineState {
  /** The server's line id; null on this phone's own sending until it syncs. */
  id: string | null;
  productId: string;
  productName: string;
  unit: string;
  /** In thousandths of the item's base unit. */
  quantityMilli: bigint;
}

/**
 * INV-10: shop stock on the way, sent from this station or to it. It leaves the phone once its arrival
 * syncs. Its cost is not on the phone.
 */
export interface TransferState {
  id: string;
  /** `out`: sent from this station; `in`: on its way here. */
  direction: 'in' | 'out';
  /** The other station's name. */
  otherStation: string;
  note: string;
  sentAt: string;
  lines: TransferLineState[];
  /** This phone recorded its arrival, not yet sent. */
  arrived: boolean;
  /** Not yet uploaded. */
  pending: boolean;
}

/** BR-MRT-03: an item that can be opened, and what one of it turns into. */
export interface DrumState {
  productId: string;
  name: string;
  /** Its own unit, such as `drum`. */
  unit: string;
  intoProductId: string;
  intoName: string;
  /** The litres in one, thousandths. */
  litresMilli: bigint;
}

/** BR-MRT-03: a drum opened on this phone and not sent yet. */
export interface DrumOpeningState {
  id: string;
  name: string;
  unit: string;
  intoName: string;
  drumsMilli: bigint;
  litresMilli: bigint;
  openedAt: string;
}

export interface StockSnapshot {
  stationId: string | null;
  suppliers: { id: string; name: string }[];
  items: StockItem[];
  orders: OrderState[];
  receipts: ReceiptState[];
  counts: CountState[];
  writeOffs: WriteOffState[];
  /** INV-10: the business's other open stations, to send to. */
  destinations: { id: string; name: string }[];
  transfers: TransferState[];
  /** BR-MRT-03. */
  drums: DrumState[];
  drumOpenings: DrumOpeningState[];
}

export const EMPTY_STOCK: StockSnapshot = {
  stationId: null,
  suppliers: [],
  items: [],
  orders: [],
  receipts: [],
  counts: [],
  writeOffs: [],
  destinations: [],
  transfers: [],
  drums: [],
  drumOpenings: [],
};

/** The tables whose change reads the stock again. */
export const STOCK_WATCHED = [
  'ps_crud',
  'stations',
  'products',
  'product_units',
  'mart_suppliers',
  'purchase_orders',
  'purchase_order_lines',
  'goods_receipts',
  'goods_receipt_lines',
  'stock_counts',
  'stock_count_items',
  'stock_count_entries',
  'stock_write_offs',
  'mart_transfer_stations',
  'stock_transfers',
  'stock_transfer_lines',
  'stock_transfer_arrivals',
  'stock_drums',
  'stock_drum_openings',
  'barcodes',
  'product_categories',
];

export interface StockStore {
  /** Calls `onChange` now and whenever the snapshot changes; returns the unsubscribe. */
  watch(onChange: (snapshot: StockSnapshot) => void): () => void;
}

/** A line as it goes up in a receipt's JSON (contracts goodsReceiptLineInput). */
export interface UploadedLine {
  orderLineId: string | null;
  productId: string;
  unitId: string | null;
  quantityMilli: string;
  unitCostKobo: string;
  batchNo: string | null;
  expiresOn: string | null;
}

const big = (value: unknown): bigint => {
  try {
    return value === null || value === undefined || value === '' ? 0n : BigInt(value as string);
  } catch {
    return 0n;
  }
};

/** Receipts whose goods count against their order line: in stock, or waiting on the premises (INV-04). */
const COUNTED = new Set(['posted', 'pending_approval']);

function uploadedLines(text: string | null): UploadedLine[] {
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? (parsed as UploadedLine[]) : [];
  } catch {
    return [];
  }
}

export async function readStock(db: StockDb): Promise<StockSnapshot> {
  const [here] = await db.getAll<{ id: string }>('SELECT id FROM stations LIMIT 1');
  const [suppliers, products, units, orders, orderLines, receipts, receiptLines] =
    await Promise.all([
      db.getAll<{ id: string; name: string }>(
        'SELECT id, name FROM mart_suppliers WHERE archived_at IS NULL ORDER BY lower(name)',
      ),
      db.getAll<{
        id: string;
        name: string;
        unit: string;
        sku: string | null;
        track_expiry: number | null;
      }>(
        `SELECT id, name, unit, sku, track_expiry FROM products
        WHERE kind = 'mart' AND archived_at IS NULL ORDER BY lower(name)`,
      ),
      db.getAll<{ id: string; product_id: string; name: string; factor_milli: string }>(
        `SELECT id, product_id, name, CAST(factor_milli AS TEXT) AS factor_milli FROM product_units
        WHERE archived_at IS NULL ORDER BY factor_milli`,
      ),
      db.getAll<{
        id: string;
        order_no: number;
        supplier_id: string;
        supplier_name: string | null;
        status: string;
        expected_on: string | null;
      }>(
        `SELECT o.id, o.order_no, o.supplier_id, s.name AS supplier_name, o.status, o.expected_on
         FROM purchase_orders o LEFT JOIN mart_suppliers s ON s.id = o.supplier_id
        WHERE o.status IN ('sent', 'partly_received') ORDER BY o.order_no DESC`,
      ),
      db.getAll<{
        id: string;
        order_id: string;
        product_id: string;
        product_name: string | null;
        unit_id: string | null;
        unit_name: string;
        factor_milli: string;
        quantity_milli: string;
        unit_cost_kobo: string;
      }>(
        `SELECT l.id, l.order_id, l.product_id, p.name AS product_name, l.unit_id, l.unit_name,
              l.factor_milli, l.quantity_milli, l.unit_cost_kobo
         FROM purchase_order_lines l LEFT JOIN products p ON p.id = l.product_id
        ORDER BY l.order_id, l.line_no`,
      ),
      db.getAll<{
        id: string;
        supplier_name: string | null;
        order_id: string | null;
        order_no: number | null;
        status: string | null;
        received_at: string | null;
        lines: string | null;
        pending: number;
      }>(
        `SELECT r.id, s.name AS supplier_name, r.order_id, o.order_no, r.status, r.received_at, r.lines,
              EXISTS (SELECT 1 FROM ps_crud c WHERE c.data LIKE '%' || r.id || '%') AS pending
         FROM goods_receipts r
         LEFT JOIN mart_suppliers s ON s.id = r.supplier_id
         LEFT JOIN purchase_orders o ON o.id = r.order_id
        ORDER BY r.received_at DESC LIMIT 50`,
      ),
      db.getAll<{ receipt_id: string; order_line_id: string | null; base_quantity_milli: string }>(
        'SELECT receipt_id, order_line_id, base_quantity_milli FROM goods_receipt_lines',
      ),
    ]);
  const codesOf = new Map<string, string[]>();
  for (const { product_id, code } of await db.getAll<{ product_id: string; code: string }>(
    'SELECT product_id, code FROM barcodes',
  ))
    codesOf.set(product_id, [...(codesOf.get(product_id) ?? []), code]);

  const factorOf = new Map(units.map((unit) => [unit.id, big(unit.factor_milli)]));
  const transfers = await readTransfers(db, here?.id ?? null);
  const onTheWay = new Map<string, bigint>();
  for (const transfer of transfers)
    if (transfer.direction === 'in' && !transfer.arrived)
      for (const line of transfer.lines)
        onTheWay.set(line.productId, (onTheWay.get(line.productId) ?? 0n) + line.quantityMilli);
  const counts = await readCounts(db, await readWaiting(db, factorOf), onTheWay);
  const received = new Map<string, bigint>();
  const add = (orderLineId: string | null, baseMilli: bigint) => {
    if (orderLineId) received.set(orderLineId, (received.get(orderLineId) ?? 0n) + baseMilli);
  };
  const serverLines = new Map<string, typeof receiptLines>();
  for (const line of receiptLines) {
    const list = serverLines.get(line.receipt_id) ?? [];
    list.push(line);
    serverLines.set(line.receipt_id, list);
  }
  const lineCounts = new Map<string, number>();
  for (const receipt of receipts) {
    const fromServer = serverLines.get(receipt.id);
    const own = uploadedLines(receipt.lines);
    lineCounts.set(receipt.id, fromServer?.length ?? own.length);
    if (!COUNTED.has(receipt.status ?? 'posted')) continue;
    // The server's lines once they sync; until then this phone's own.
    if (fromServer)
      for (const line of fromServer) add(line.order_line_id, big(line.base_quantity_milli));
    else
      for (const line of own)
        add(
          line.orderLineId,
          baseQuantityMilli(
            big(line.quantityMilli),
            line.unitId ? (factorOf.get(line.unitId) ?? 1000n) : 1000n,
          ),
        );
  }

  return {
    stationId: here?.id ?? null,
    suppliers,
    items: products.map((product) => ({
      id: product.id,
      name: product.name,
      unit: product.unit,
      sku: product.sku ?? null,
      barcodes: codesOf.get(product.id) ?? [],
      trackExpiry: Boolean(product.track_expiry),
      units: [
        { id: null, name: product.unit, factorMilli: 1000n },
        ...units
          .filter((unit) => unit.product_id === product.id)
          .map((unit) => ({ id: unit.id, name: unit.name, factorMilli: big(unit.factor_milli) })),
      ],
    })),
    orders: orders.map((order) => ({
      id: order.id,
      number: purchaseOrderNumber(order.order_no),
      supplierId: order.supplier_id,
      supplierName: order.supplier_name ?? '',
      status: order.status,
      expectedOn: order.expected_on,
      lines: orderLines
        .filter((line) => line.order_id === order.id)
        .map((line) => ({
          id: line.id,
          productId: line.product_id,
          productName: line.product_name ?? '',
          unitId: line.unit_id,
          unitName: line.unit_name,
          factorMilli: big(line.factor_milli),
          quantityMilli: big(line.quantity_milli),
          unitCostKobo: big(line.unit_cost_kobo),
          receivedBaseMilli: received.get(line.id) ?? 0n,
        })),
    })),
    receipts: receipts.map((receipt) => ({
      id: receipt.id,
      supplierName: receipt.supplier_name ?? '',
      orderNumber: receipt.order_no === null ? null : purchaseOrderNumber(receipt.order_no),
      status: receipt.status ?? 'posted',
      receivedAt: receipt.received_at ?? '',
      lineCount: lineCounts.get(receipt.id) ?? 0,
      pending: Boolean(receipt.pending),
    })),
    counts,
    writeOffs: await readWriteOffs(db),
    ...(await readDrums(db)),
    destinations: (
      await db.getAll<{ id: string; name: string }>(
        'SELECT id, name FROM mart_transfer_stations ORDER BY lower(name)',
      )
    ).filter((station) => station.id !== here?.id),
    transfers,
  };
}

/** A line as it goes up in a transfer's JSON (contracts stockTransferUpload). */
interface UploadedTransferLine {
  productId: string;
  quantityMilli: string;
}

/**
 * INV-10: transfers on the way from or to this station: the server's with their lines, and this phone's own
 * sending with the lines it sent until it syncs. An arrival recorded here marks its transfer until it syncs.
 */
async function readTransfers(db: StockDb, here: string | null): Promise<TransferState[]> {
  const [transfers, lines, arrivals] = await Promise.all([
    db.getAll<{
      id: string;
      station_id: string | null;
      to_station_id: string | null;
      from_name: string | null;
      to_name: string | null;
      note: string | null;
      sent_at: string | null;
      lines: string | null;
      pending: number;
    }>(
      `SELECT x.id, x.station_id, x.to_station_id, f.name AS from_name, d.name AS to_name, x.note,
              x.sent_at, x.lines,
              EXISTS (SELECT 1 FROM ps_crud c WHERE c.data LIKE '%' || x.id || '%') AS pending
         FROM stock_transfers x
         LEFT JOIN mart_transfer_stations f ON f.id = x.station_id
         LEFT JOIN mart_transfer_stations d ON d.id = x.to_station_id
        WHERE x.status IS NULL OR x.status = 'sent'
        ORDER BY x.sent_at DESC LIMIT 50`,
    ),
    db.getAll<{
      id: string;
      transfer_id: string;
      product_id: string;
      quantity_milli: string;
    }>(
      `SELECT id, transfer_id, product_id, CAST(quantity_milli AS TEXT) AS quantity_milli
         FROM stock_transfer_lines ORDER BY transfer_id, line_no`,
    ),
    db.getAll<{ transfer_id: string }>('SELECT transfer_id FROM stock_transfer_arrivals'),
  ]);
  const items = new Map(
    (
      await db.getAll<{ id: string; name: string; unit: string }>(
        "SELECT id, name, unit FROM products WHERE kind = 'mart'",
      )
    ).map((item) => [item.id, item]),
  );
  const arrived = new Set(arrivals.map((arrival) => arrival.transfer_id));
  const line = (productId: string, id: string | null, quantityMilli: bigint) => ({
    id,
    productId,
    productName: items.get(productId)?.name ?? '',
    unit: items.get(productId)?.unit ?? '',
    quantityMilli,
  });
  return transfers.map((transfer) => {
    // This phone's own sending has no station_id until it syncs: the server takes the phone's station.
    const direction: 'in' | 'out' =
      transfer.to_station_id !== null && transfer.to_station_id === here ? 'in' : 'out';
    const fromServer = lines.filter((each) => each.transfer_id === transfer.id);
    let own: UploadedTransferLine[] = [];
    if (fromServer.length === 0 && transfer.lines)
      try {
        const parsed: unknown = JSON.parse(transfer.lines);
        own = Array.isArray(parsed) ? (parsed as UploadedTransferLine[]) : [];
      } catch {
        own = [];
      }
    return {
      id: transfer.id,
      direction,
      otherStation: (direction === 'in' ? transfer.from_name : transfer.to_name) ?? '',
      note: transfer.note ?? '',
      sentAt: transfer.sent_at ?? '',
      lines:
        fromServer.length > 0
          ? fromServer.map((each) => line(each.product_id, each.id, big(each.quantity_milli)))
          : own.map((each) => line(each.productId, null, big(each.quantityMilli))),
      arrived: arrived.has(transfer.id),
      pending: Boolean(transfer.pending),
    };
  });
}

/** BR-MRT-03: what can be opened here, and what this phone opened and has not sent. */
async function readDrums(db: StockDb): Promise<Pick<StockSnapshot, 'drums' | 'drumOpenings'>> {
  const [drums, openings] = await Promise.all([
    db.getAll<{
      id: string;
      name: string;
      unit: string;
      into_product_id: string;
      into_name: string;
      litres_milli: string;
    }>(
      `SELECT d.id, p.name, p.unit, d.into_product_id, i.name AS into_name, d.litres_milli
         FROM stock_drums d
         JOIN products p ON p.id = d.id AND p.archived_at IS NULL
         JOIN products i ON i.id = d.into_product_id AND i.archived_at IS NULL
        ORDER BY lower(p.name)`,
    ),
    db.getAll<{
      id: string;
      name: string | null;
      unit: string | null;
      into_name: string | null;
      drums_milli: string | null;
      litres_each_milli: string | null;
      opened_at: string | null;
    }>(
      `SELECT o.id, p.name, p.unit, i.name AS into_name, o.drums_milli, o.litres_each_milli, o.opened_at
         FROM stock_drum_openings o
         LEFT JOIN products p ON p.id = o.product_id
         LEFT JOIN products i ON i.id = o.into_product_id
        ORDER BY o.opened_at DESC LIMIT 50`,
    ),
  ]);
  return {
    drums: drums.map((row) => ({
      productId: row.id,
      name: row.name,
      unit: row.unit,
      intoProductId: row.into_product_id,
      intoName: row.into_name,
      litresMilli: big(row.litres_milli),
    })),
    drumOpenings: openings.map((row) => ({
      id: row.id,
      name: row.name ?? '',
      unit: row.unit ?? '',
      intoName: row.into_name ?? '',
      drumsMilli: big(row.drums_milli),
      litresMilli: (big(row.drums_milli) / 1000n) * big(row.litres_each_milli),
      openedAt: row.opened_at ?? '',
    })),
  };
}

/** BR-MRT-03: keeps what the sync token said can be opened. An older server says nothing: then nothing changes. */
export async function rememberDrums(
  tx: { execute(sql: string, params?: unknown[]): Promise<unknown> },
  drums: readonly { productId: string; intoProductId: string; litresMilli: string }[] | undefined,
): Promise<void> {
  if (!drums) return;
  await tx.execute('DELETE FROM stock_drums');
  for (const drum of drums)
    await tx.execute(
      'INSERT INTO stock_drums (id, into_product_id, litres_milli) VALUES (?, ?, ?)',
      [drum.productId, drum.intoProductId, drum.litresMilli],
    );
}

/** INV-07: the write-offs on the phone, the newest first. */
async function readWriteOffs(db: StockDb): Promise<WriteOffState[]> {
  const rows = await db.getAll<{
    id: string;
    product_name: string | null;
    unit: string | null;
    quantity_milli: string | null;
    reason: string | null;
    note: string | null;
    status: string | null;
    requested_at: string | null;
    requested_by: string | null;
    pending: number;
  }>(
    `SELECT w.id, p.name AS product_name, p.unit, CAST(w.quantity_milli AS TEXT) AS quantity_milli,
            w.reason, w.note, w.status, w.requested_at, w.requested_by,
            EXISTS (SELECT 1 FROM ps_crud c WHERE c.data LIKE '%' || w.id || '%') AS pending
       FROM stock_write_offs w LEFT JOIN products p ON p.id = w.product_id
      ORDER BY w.requested_at DESC LIMIT 50`,
  );
  return rows.map((row) => ({
    id: row.id,
    productName: row.product_name ?? '',
    unit: row.unit ?? '',
    quantityMilli: big(row.quantity_milli),
    reason: row.reason ?? 'other',
    note: row.note ?? '',
    status: row.status,
    requestedAt: row.requested_at ?? '',
    requestedBy: row.requested_by ?? '',
    pending: Boolean(row.pending),
  }));
}

/**
 * INV-04, INV-05: per item, the goods waiting for approval at the station, in base thousandths: the server's
 * lines once they sync (the sync rules send every waiting receipt, with or without an order), and until then
 * this phone's own.
 */
async function readWaiting(
  db: StockDb,
  factorOf: Map<string, bigint>,
): Promise<Map<string, bigint>> {
  const [receipts, lines] = await Promise.all([
    db.getAll<{ id: string; lines: string | null }>(
      "SELECT id, lines FROM goods_receipts WHERE status = 'pending_approval'",
    ),
    db.getAll<{ receipt_id: string; product_id: string; base_quantity_milli: string }>(
      `SELECT l.receipt_id, l.product_id, CAST(l.base_quantity_milli AS TEXT) AS base_quantity_milli
         FROM goods_receipt_lines l JOIN goods_receipts r ON r.id = l.receipt_id
        WHERE r.status = 'pending_approval'`,
    ),
  ]);
  const waiting = new Map<string, bigint>();
  const add = (productId: string, baseMilli: bigint) =>
    waiting.set(productId, (waiting.get(productId) ?? 0n) + baseMilli);
  const synced = new Set<string>();
  for (const line of lines) {
    synced.add(line.receipt_id);
    add(line.product_id, big(line.base_quantity_milli));
  }
  for (const receipt of receipts) {
    if (synced.has(receipt.id)) continue;
    for (const line of uploadedLines(receipt.lines))
      add(
        line.productId,
        baseQuantityMilli(
          big(line.quantityMilli),
          line.unitId ? (factorOf.get(line.unitId) ?? 1000n) : 1000n,
        ),
      );
  }
  return waiting;
}

/** INV-05, INV-06: the open counts, their items and this device's counter's figures. */
async function readCounts(
  db: StockDb,
  waiting: Map<string, bigint>,
  onTheWay: Map<string, bigint>,
): Promise<CountState[]> {
  const counts = await db.getAll<{
    id: string;
    kind: string;
    opening: number | null;
    double_count: number | null;
    category_name: string | null;
    note: string | null;
    started_at: string | null;
  }>(
    `SELECT c.id, c.kind, c.opening, c.double_count, k.name AS category_name, c.note, c.started_at
         FROM stock_counts c LEFT JOIN product_categories k ON k.id = c.category_id
        WHERE c.status = 'open' ORDER BY c.started_at DESC`,
  );
  if (counts.length === 0) return [];
  const [items, entries, codes] = await Promise.all([
    db.getAll<{ count_id: string; product_id: string; name: string | null; unit: string | null }>(
      `SELECT i.count_id, i.product_id, p.name, p.unit
         FROM stock_count_items i LEFT JOIN products p ON p.id = i.product_id
        ORDER BY lower(p.name)`,
    ),
    db.getAll<{
      id: string;
      count_id: string;
      product_id: string;
      round: number | null;
      counted_milli: string | null;
      counted_at: string | null;
      counted_by: string | null;
      unit_cost_kobo: string | null;
      pending: number;
    }>(
      `SELECT e.id, e.count_id, e.product_id, e.round, CAST(e.counted_milli AS TEXT) AS counted_milli,
              e.counted_at, e.counted_by, CAST(e.unit_cost_kobo AS TEXT) AS unit_cost_kobo,
              EXISTS (SELECT 1 FROM ps_crud c WHERE c.data LIKE '%' || e.id || '%') AS pending
         FROM stock_count_entries e ORDER BY e.counted_at`,
    ),
    db.getAll<{ product_id: string; code: string }>('SELECT product_id, code FROM barcodes'),
  ]);
  const codesOf = new Map<string, string[]>();
  for (const { product_id, code } of codes)
    codesOf.set(product_id, [...(codesOf.get(product_id) ?? []), code]);
  const entriesOf = new Map<string, CountEntryState[]>();
  for (const entry of entries) {
    const key = `${entry.count_id}:${entry.product_id}`;
    entriesOf.set(key, [
      ...(entriesOf.get(key) ?? []),
      {
        id: entry.id,
        round: entry.round ?? 1,
        countedMilli: big(entry.counted_milli),
        countedAt: entry.counted_at ?? '',
        countedBy: entry.counted_by ?? '',
        unitCostKobo: entry.unit_cost_kobo === null ? null : big(entry.unit_cost_kobo),
        pending: Boolean(entry.pending),
      },
    ]);
  }
  return counts.map((count) => ({
    id: count.id,
    kind: count.kind === 'full' ? 'full' : 'cycle',
    opening: Boolean(count.opening),
    doubleCount: Boolean(count.double_count),
    categoryName: count.category_name,
    note: count.note,
    startedAt: count.started_at ?? '',
    items: items
      .filter((item) => item.count_id === count.id)
      .map((item) => ({
        productId: item.product_id,
        name: item.name ?? '',
        unit: item.unit ?? '',
        barcodes: codesOf.get(item.product_id) ?? [],
        entries: entriesOf.get(`${count.id}:${item.product_id}`) ?? [],
        waitingMilli: waiting.get(item.product_id) ?? 0n,
        onTheWayMilli: onTheWay.get(item.product_id) ?? 0n,
      })),
  }));
}

export function sqliteStockStore(db: StockDb): StockStore {
  return {
    watch(onChange) {
      let live = true;
      const emit = inOrder(
        () =>
          readStock(db).catch((error: unknown) => {
            reportError(error, 'stock.read');
            return EMPTY_STOCK;
          }),
        (snapshot) => {
          if (live) onChange(snapshot);
        },
      );
      emit();
      const abort = new AbortController();
      db.onChangeWithCallback({ onChange: emit }, { tables: STOCK_WATCHED, signal: abort.signal });
      return () => {
        live = false;
        abort.abort();
      };
    },
  };
}

/** For tests and previews: keeps the stock in memory. */
export function memoryStockStore(initial: Partial<StockSnapshot> = {}) {
  let snapshot: StockSnapshot = { ...EMPTY_STOCK, ...initial };
  const listeners = new Set<(snapshot: StockSnapshot) => void>();
  const store = {
    get snapshot() {
      return snapshot;
    },
    set(next: Partial<StockSnapshot>) {
      snapshot = { ...snapshot, ...next };
      listeners.forEach((listener) => listener(snapshot));
    },
    watch(onChange: (snapshot: StockSnapshot) => void) {
      listeners.add(onChange);
      onChange(snapshot);
      return () => {
        listeners.delete(onChange);
      };
    },
  };
  return store;
}

/** The store's snapshot, kept current; the empty one where there is no store (older tests and previews). */
export function useStock(store: StockStore | undefined): StockSnapshot {
  const [snapshot, setSnapshot] = useState<StockSnapshot>(EMPTY_STOCK);
  useEffect(() => (store ? store.watch(setSnapshot) : undefined), [store]);
  return snapshot;
}
