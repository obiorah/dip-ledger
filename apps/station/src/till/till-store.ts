import {
  DEFAULT_TILL_THRESHOLDS,
  DEFAULT_TRADING_DAY_START,
  MAX_PARKED_SALES,
  nextReceiptSeq,
  receiptNumber,
  type PriceRecord,
  type TerminalTotal,
  type VarianceBand,
  type VarianceThresholds,
  type ReceiptData,
  type VatRate,
} from '@dip-ledger/domain';
import type { ReceiptForReturnAnswer } from '@dip-ledger/contracts';
import {
  buildCatalogue,
  type BarcodeRow,
  type ProductRow,
  type TillCatalogue,
  type UnitRow,
} from './catalogue';
import { newId } from '../sync/ids';
import { inOrder } from '../sync/in-order';
import {
  cartFromJson,
  cartToJson,
  type Cart,
  type FuelSaleOffer,
  type StationPromotion,
} from './cart';
import type { PrinterChoice } from './printer';
import { NO_HEADER, readHeader, savedReceipt, type ReceiptHeader } from './receipt-data';
import { NO_SHOP_TAKINGS, readShopTakings, type ShopTakings } from './shop-takings';
import { readShopTills } from './shop-tills';
import { reportError } from '../error-reports';

// POS-01 to POS-05, POS-08, POS-10, POS-14: the till's view of the device's database. It reads the synced
// mart tables itself, so the fuel screens' snapshot (powersync.ts) stays as it is, and keeps two tables
// that never leave the device: the parked sales and this device's receipt numbering.

const DEVICE_ROW = 'device';
const PRINTER_ROW = 'printer';

/** What the sync token tells the till (contracts' syncToken.mart). */
export interface TillDeviceInfo {
  deviceCode: number;
  lastReceiptSeq: number | null;
  vatRates: { rateBp: number; effectiveAt: string }[];
}

/** The smallest part of a PowerSync database the till uses, so tests can give their own. */
export interface TillTx {
  getAll<T>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<unknown>;
}

export interface TillDb {
  getAll<T>(sql: string, params?: unknown[]): Promise<T[]>;
  writeTransaction<T>(run: (tx: TillTx) => Promise<T>): Promise<T>;
  onChangeWithCallback(
    handler: { onChange: (event?: { changedTables: string[] }) => void },
    options: { tables: string[]; signal: AbortSignal },
  ): void;
}

export interface TillSettings {
  /** POS-01: the default opening float. */
  openingFloatKobo: bigint;
  /** POS-11, BR-MRT-04: the till's own variance limits. */
  varianceLimits: VarianceThresholds;
  /** POS-06: the cashier's discount limit, basis points. */
  discountLimitBp: number;
  /** POS-09: the cashier's refund limit. */
  returnLimitKobo: bigint;
}

export interface TillState {
  id: string;
  cashierId: string;
  cashierName: string | null;
  openingFloatKobo: bigint;
  /** open, pending_approval or closed. */
  status: string;
  openedAt: string;
  deviceId: string | null;
  /** POS-12: the shift of an attendant's forecourt till; null for a mart till. */
  shiftId: string | null;
  /** POS-11: its counts, first to last. */
  counts: TillCount[];
  /** POS-11, BR-MRT-04: what it took, net of voids and refunds, as this device knows it. */
  takings: TillTakings;
  /** PRD-GAPS No. 112: the card terminals' totals of its last count, for a recount to start from. */
  terminals?: TerminalTotal[];
}

/** POS-11: one count of a till at its close, with the decision on it if any. */
export interface TillCount {
  id: string;
  attempt: number;
  band: VarianceBand;
  expectedKobo: bigint;
  declaredKobo: bigint;
  varianceKobo: bigint;
  createdBy: string | null;
  decision: 'accept' | 'recount' | null;
  comment: string | null;
  decidedByName: string | null;
}

export interface TillTakings {
  cashKobo: bigint;
  cashRefundsKobo: bigint;
  cardKobo: bigint;
  transferKobo: bigint;
}

export const NO_TAKINGS: TillTakings = {
  cashKobo: 0n,
  cashRefundsKobo: 0n,
  cardKobo: 0n,
  transferKobo: 0n,
};

/**
 * POS-11: where a till is in its close. `waiting`: counted, its difference waits for a manager;
 * `recount`: sent back to count again; `closed`: counted and done, here or on the server.
 */
export type TillPhase = 'open' | 'waiting' | 'recount' | 'closed';

export function tillPhase(till: Pick<TillState, 'status' | 'counts'>): TillPhase {
  if (till.status === 'closed') return 'closed';
  const last = till.counts[till.counts.length - 1];
  if (!last) return till.status === 'pending_approval' ? 'waiting' : 'open';
  if (last.decision === 'recount') return 'recount';
  if (last.decision === 'accept' || last.band === 'automatic') return 'closed';
  return 'waiting';
}

export interface TillSaleState {
  id: string;
  tillId: string;
  receiptNo: string;
  totalKobo: bigint;
  soldAt: string;
  /** Not yet uploaded. */
  pending: boolean;
  /** POS-09: voided, here or on the server. */
  voided: boolean;
  /** POS-09: some of it came back. */
  returned: boolean;
}

/** POS-09: a line of a receipt, with how much of it came back already. */
export interface ReceiptLine {
  id: string;
  productId: string;
  name: string;
  unitName: string;
  /** Thousandths of the base unit in one of `unitName`. */
  factorMilli: bigint;
  quantityMilli: bigint;
  netKobo: bigint;
  vatKobo: bigint;
  returnedMilli: bigint;
  /** POS-06: the promotion that made it free, and whether it came with a fuel sale. */
  promotionId: string | null;
  withFuel: boolean;
}

/** POS-09: a receipt found to take goods back against. */
export interface ReceiptForReturn {
  saleId: string;
  receiptNo: string;
  totalKobo: bigint;
  soldAt: string;
  /** Not yet on the server: its lines are not known here, so it cannot come back yet. */
  pending: boolean;
  voided: boolean;
  lines: ReceiptLine[];
  /** How it was paid; a refund goes back in cash or one of these. */
  methods: string[];
}

export interface ParkedSale {
  id: string;
  tillId: string;
  cashierId: string;
  parkedAt: string;
  cart: Cart;
}

export interface QuickKey {
  page: number;
  position: number;
  productId: string;
  unitId: string | null;
}

export interface TillSnapshot {
  /** This device's station; null before the first download. */
  stationId: string | null;
  settings: TillSettings;
  /** POS-08: the station's code; null before the first download. */
  stationCode: string | null;
  /** POS-08: this device's code; null before its first sync token. */
  deviceCode: number | null;
  vatRates: VatRate[];
  /** The station's tills on this device that are not yet closed. */
  tills: TillState[];
  /** The sales of those tills, newest first. */
  sales: TillSaleState[];
  parked: ParkedSale[];
  quickKeys: QuickKey[];
  catalogue: TillCatalogue;
  /** Every mart price that can apply here, future ones included. */
  prices: PriceRecord[];
  /** POS-07: the business and station a receipt names. */
  header: ReceiptHeader;
  /** POS-07: the printer this phone uses; null when none was chosen. */
  printer: PrinterChoice | null;
  /** POS-06: the station's promotions not stopped, running or not. */
  promotions: StationPromotion[];
  /** POS-06: this station's fuel sales on the phone, newest first, for a free item with fuel. */
  fuelSales: (FuelSaleOffer & { tradingDay: string })[];
  /** The business's trading-day start, "06:00". */
  dayStart: string;
  /** POS-12: this station's shifts still open on the phone; a forecourt till opens only for one. */
  openShiftIds: string[];
  /** PRD-GAPS No. 112: the card terminals this station has named before, so that each keeps one name. */
  terminalNames?: string[];
}

export const EMPTY_TILL: TillSnapshot = {
  stationId: null,
  settings: {
    openingFloatKobo: 0n,
    varianceLimits: DEFAULT_TILL_THRESHOLDS,
    discountLimitBp: 0,
    returnLimitKobo: 0n,
  },
  stationCode: null,
  deviceCode: null,
  vatRates: [],
  tills: [],
  sales: [],
  parked: [],
  quickKeys: [],
  catalogue: buildCatalogue([], [], []),
  prices: [],
  header: NO_HEADER,
  printer: null,
  promotions: [],
  fuelSales: [],
  openShiftIds: [],
  dayStart: DEFAULT_TRADING_DAY_START,
};

/** The tables whose change reads the till again. */
export const TILL_TABLES = [
  'ps_crud',
  'products',
  'mart_products',
  'product_units',
  'barcodes',
  'barcode_links',
  'prices',
  'mart_settings',
  'stations',
  'mart_stations',
  'quick_keys',
  'till_sessions',
  'mart_sales',
  'mart_sale_payments',
  'mart_sale_voids',
  'mart_returns',
  'mart_return_lines',
  'till_closings',
  'till_decisions',
  'terminal_totals',
  'shop_tills',
  'parked_sales',
  'till_device',
  'tenants',
  'till_printer',
  'promotions',
  'fuel_sales',
  'fuel_sale_voids',
  'shifts',
  'mart_sale_lines',
];

const big = (value: unknown, fallback = 0n): bigint => {
  if (value === null || value === undefined || value === '') return fallback;
  try {
    return BigInt(value as string | number);
  } catch {
    return fallback;
  }
};

/** POS-02, POS-04: the tables the catalogue is built from. */
export const CATALOGUE_TABLES = [
  'products',
  'mart_products',
  'product_units',
  'barcodes',
  'barcode_links',
];

/** A table PowerSync names in a change, as the app's schema names it. */
const tableName = (name: string) => name.replace(/^ps_data(_local)?__/, '');

/**
 * Reads the till. The catalogue is built again only after a change to one of its tables (`changed`), so a
 * rename, a VAT status, a pack size, an archive or a moved barcode reaches an open till at once, and a
 * sale does not rebuild 3,000 items.
 */
export function tillReader(db: TillDb) {
  let version = 0;
  let catalogue: { version: number; value: TillCatalogue } | null = null;

  /** A change PowerSync reported; no list of tables means anything may have changed. */
  const changed = (tables?: string[]) => {
    if (!tables || tables.some((name) => CATALOGUE_TABLES.includes(tableName(name)))) version += 1;
  };

  const readCatalogue = async () => {
    const built = version;
    if (catalogue?.version === built) return catalogue.value;
    const [products, units, barcodes] = await Promise.all([
      db.getAll<ProductRow>(
        `SELECT p.id, p.name, p.sku, p.unit, p.vat_status, m.forecourt, p.archived_at
           FROM products p LEFT JOIN mart_products m ON m.id = p.id WHERE p.kind = 'mart'`,
      ),
      db.getAll<UnitRow>(
        'SELECT id, product_id, name, factor_milli, archived_at FROM product_units',
      ),
      // POS-04: a code linked here counts at once, before the server's copy comes down.
      db.getAll<BarcodeRow>(
        'SELECT product_id, code FROM barcodes UNION ALL SELECT product_id, code FROM barcode_links',
      ),
    ]);
    const value = buildCatalogue(products, units, barcodes);
    if (!catalogue || catalogue.version < built) catalogue = { version: built, value };
    return value;
  };

  const read = async function read(): Promise<TillSnapshot> {
    // The device's own station: it downloads only that one (DEV-08).
    const [here] = await db.getAll<{ id: string }>('SELECT id FROM stations LIMIT 1');
    if (!here) return EMPTY_TILL;
    const stationId = here.id;
    const [settings] = await db.getAll<Record<string, string | number | null>>(
      'SELECT * FROM mart_settings LIMIT 1',
    );
    const [station] = await db.getAll<{ code: string | null }>(
      'SELECT code FROM mart_stations WHERE id = ?',
      [stationId],
    );
    const [device] = await db.getAll<{ code: number | null; vat_rates: string | null }>(
      'SELECT code, vat_rates FROM till_device WHERE id = ?',
      [DEVICE_ROW],
    );
    const tills = await db.getAll<Record<string, string | null>>(
      `SELECT id, cashier_id, cashier_name, opening_float_kobo, status, opened_at, device_id, shift_id
         FROM till_sessions WHERE station_id = ? AND ifnull(status, 'open') <> 'closed'
         ORDER BY opened_at`,
      [stationId],
    );
    const sales = await db.getAll<Record<string, string | null>>(
      `SELECT s.id, s.till_session_id, s.receipt_no, s.total_kobo, s.sold_at,
              EXISTS (SELECT 1 FROM mart_sale_voids v WHERE v.sale_id = s.id) AS voided,
              EXISTS (SELECT 1 FROM mart_returns r WHERE r.sale_id = s.id) AS returned
         FROM mart_sales s
         JOIN till_sessions t ON t.id = s.till_session_id
        WHERE t.station_id = ? AND ifnull(t.status, 'open') <> 'closed'
        ORDER BY s.sold_at DESC`,
      [stationId],
    );
    const counts = await db.getAll<Record<string, string | number | null>>(
      `SELECT c.id, c.till_session_id, c.attempt, c.band, c.expected_cash_kobo, c.declared_cash_kobo,
              c.variance_kobo, c.created_by, d.decision, d.comment, d.decided_by_name
         FROM till_closings c
         JOIN till_sessions t ON t.id = c.till_session_id
         LEFT JOIN till_decisions d ON d.closing_id = c.id
        WHERE t.station_id = ? AND ifnull(t.status, 'open') <> 'closed'
        ORDER BY c.attempt`,
      [stationId],
    );
    // BR-MRT-04: the server's payment rows, or the sale's own until they come down; voided sales not.
    const paid = await db.getAll<Record<string, string | null>>(
      `SELECT s.till_session_id, s.payments,
              (SELECT json_group_array(json_object('method', p.method, 'amount_kobo', p.amount_kobo))
                 FROM mart_sale_payments p WHERE p.sale_id = s.id) AS rows
         FROM mart_sales s
         JOIN till_sessions t ON t.id = s.till_session_id
        WHERE t.station_id = ? AND ifnull(t.status, 'open') <> 'closed'
          AND NOT EXISTS (SELECT 1 FROM mart_sale_voids v WHERE v.sale_id = s.id)`,
      [stationId],
    );
    const refunds = await db.getAll<Record<string, string | null>>(
      `SELECT r.till_session_id, r.refund_method, r.refund_kobo
         FROM mart_returns r
         JOIN till_sessions t ON t.id = r.till_session_id
        WHERE t.station_id = ? AND ifnull(t.status, 'open') <> 'closed'`,
      [stationId],
    );
    const takings = takingsByTill(paid, refunds);
    const shopTills = await readShopTills(db, DEFAULT_TRADING_DAY_START);
    const shared = await db.getAll<{ label: string }>(
      'SELECT label FROM terminal_totals WHERE station_id = ? ORDER BY entered_at DESC',
      [stationId],
    );
    const parked = await db.getAll<Record<string, string>>(
      'SELECT id, till_session_id, cashier_id, parked_at, cart FROM parked_sales ORDER BY parked_at',
    );
    const keys = await db.getAll<Record<string, string | number | null>>(
      'SELECT page, position, product_id, unit_id FROM quick_keys WHERE station_id = ? ORDER BY page, position',
      [stationId],
    );
    const prices = await db.getAll<Record<string, string | number | null>>(
      `SELECT r.product_id, r.unit_id, r.station_id, r.price_kobo, r.effective_at, r.ends_at
         FROM prices r JOIN products p ON p.id = r.product_id
        WHERE p.kind = 'mart' AND (r.station_id IS NULL OR r.station_id = ?)`,
      [stationId],
    );
    const promotions = await db.getAll<Record<string, string | null>>(
      `SELECT id, kind, name, product_id, buy_quantity_milli, free_product_id, free_quantity_milli,
              min_fuel_kobo, starts_at, ends_at
         FROM promotions WHERE station_id = ? ORDER BY starts_at`,
      [stationId],
    );
    // POS-06: fuel sales of shifts kept sale by sale, not voided, and whether a sale not voided already
    // gave a free item for one.
    const fuel = await db.getAll<Record<string, string | number | null>>(
      `SELECT f.id, f.amount_kobo, f.sold_at, s.trading_day
         FROM fuel_sales f JOIN shifts s ON s.id = f.shift_id
        WHERE f.station_id = ? AND s.mode = 'per_transaction'
          AND NOT EXISTS (SELECT 1 FROM fuel_sale_voids v WHERE v.sale_id = f.id)
        ORDER BY f.sold_at DESC LIMIT 200`,
      [stationId],
    );
    // POS-12: a shift closed elsewhere (a manager's count) closes its forecourt till for good.
    const openShifts = await db.getAll<{ id: string }>(
      `SELECT id FROM shifts WHERE station_id = ? AND ifnull(status, 'open') = 'open'`,
      [stationId],
    );
    const [tenant] = await db.getAll<{ day_start: string | null }>(
      'SELECT trading_day_start AS day_start FROM tenants LIMIT 1',
    );
    const queued = await queuedIds(db);
    const usedFuel = fuel.length === 0 ? new Set<string>() : await usedFuelSales(db);
    return {
      stationId,
      header: await readHeader(db, stationId),
      printer: await readPrinter(db),
      settings: settings
        ? {
            openingFloatKobo: big(settings.till_opening_float_kobo),
            varianceLimits: {
              tier1Kobo: big(settings.till_variance_tier1_kobo, DEFAULT_TILL_THRESHOLDS.tier1Kobo),
              tier2Kobo: big(settings.till_variance_tier2_kobo, DEFAULT_TILL_THRESHOLDS.tier2Kobo),
            },
            discountLimitBp: Number(settings.cashier_discount_limit_bp ?? 0),
            returnLimitKobo: big(settings.cashier_return_limit_kobo),
          }
        : EMPTY_TILL.settings,
      stationCode: station?.code ?? null,
      deviceCode: device?.code ?? null,
      vatRates: parseRates(device?.vat_rates ?? null),
      tills: tills.map((row) => ({
        id: row.id!,
        cashierId: row.cashier_id!,
        cashierName: row.cashier_name ?? null,
        openingFloatKobo: big(row.opening_float_kobo),
        status: row.status ?? 'open',
        openedAt: row.opened_at ?? '',
        deviceId: row.device_id ?? null,
        shiftId: row.shift_id ?? null,
        counts: counts
          .filter((count) => count.till_session_id === row.id)
          .map((count) => ({
            id: String(count.id),
            attempt: Number(count.attempt),
            band: (count.band ?? 'automatic') as VarianceBand,
            expectedKobo: big(count.expected_cash_kobo),
            declaredKobo: big(count.declared_cash_kobo),
            varianceKobo: big(count.variance_kobo),
            createdBy: count.created_by === null ? null : String(count.created_by),
            decision: (count.decision ?? null) as TillCount['decision'],
            comment: count.comment === null ? null : String(count.comment),
            decidedByName: count.decided_by_name === null ? null : String(count.decided_by_name),
          })),
        takings: takings.get(row.id!) ?? NO_TAKINGS,
        terminals: shopTills.find((each) => each.tillId === row.id)?.terminals ?? [],
      })),
      terminalNames: terminalNames([
        ...shopTills.flatMap((each) => each.terminals.map(({ label }) => label)),
        ...shared.map(({ label }) => label),
      ]),
      sales: sales.map((row) => ({
        id: row.id!,
        tillId: row.till_session_id!,
        receiptNo: row.receipt_no ?? '',
        totalKobo: big(row.total_kobo),
        soldAt: row.sold_at ?? '',
        pending: queued.has(row.id!.toLowerCase()),
        voided: Boolean(Number(row.voided)),
        returned: Boolean(Number(row.returned)),
      })),
      parked: parked.map((row) => ({
        id: row.id!,
        tillId: row.till_session_id!,
        cashierId: row.cashier_id!,
        parkedAt: row.parked_at!,
        cart: cartFromJson(row.cart!),
      })),
      quickKeys: keys.map((row) => ({
        page: Number(row.page),
        position: Number(row.position),
        productId: String(row.product_id),
        unitId: row.unit_id === null ? null : String(row.unit_id),
      })),
      catalogue: await readCatalogue(),
      prices: prices.map((row) => ({
        productId: String(row.product_id),
        unitId: row.unit_id === null ? null : String(row.unit_id),
        stationId: row.station_id === null ? null : String(row.station_id),
        priceKobo: big(row.price_kobo),
        effectiveAt: new Date(String(row.effective_at)),
        endsAt: row.ends_at ? new Date(String(row.ends_at)) : null,
      })),
      promotions: promotions.map((row) => ({
        id: row.id!,
        name: row.name ?? '',
        kind: row.kind === 'fuel_free_item' ? 'fuel_free_item' : 'buy_x_get_y',
        productId: row.product_id ?? null,
        buyQuantityMilli: row.buy_quantity_milli ? big(row.buy_quantity_milli) : null,
        freeProductId: row.free_product_id ?? '',
        freeQuantityMilli: big(row.free_quantity_milli),
        minFuelKobo: row.min_fuel_kobo ? big(row.min_fuel_kobo) : null,
        startsAt: new Date(String(row.starts_at)),
        endsAt: new Date(String(row.ends_at)),
        cancelledAt: null,
      })),
      fuelSales: fuel.map((row) => ({
        id: String(row.id),
        amountKobo: big(row.amount_kobo),
        soldAt: String(row.sold_at ?? ''),
        tradingDay: String(row.trading_day ?? ''),
        used: usedFuel.has(String(row.id).toLowerCase()),
      })),
      dayStart: tenant?.day_start ?? DEFAULT_TRADING_DAY_START,
      openShiftIds: openShifts.map((row) => String(row.id)),
    };
  };
  return Object.assign(read, { changed });
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * POS-14: every id named by a change still waiting to upload, read once. A sale is pending while any of
 * them names it. One pass over the queue, not a search of it for each sale, so a long offline day stays
 * quick.
 */
export async function queuedIds(db: Pick<TillDb, 'getAll'>): Promise<Set<string>> {
  const rows = await db.getAll<{ data: string | null }>('SELECT data FROM ps_crud');
  const ids = new Set<string>();
  for (const row of rows)
    for (const match of (row.data ?? '').matchAll(UUID)) ids.add(match[0].toLowerCase());
  return ids;
}

/**
 * POS-06, POS-09: the fuel sales that already gave a free item, on a sale not voided: the server's lines,
 * and this phone's own sales until their lines come down. A voided sale gives its fuel sale back; a
 * return does not.
 */
export async function usedFuelSales(db: Pick<TillDb, 'getAll'>): Promise<Set<string>> {
  const rows = await db.getAll<{ fuel_sale_id: string | null; lines: string | null }>(
    `SELECT l.fuel_sale_id, NULL AS lines FROM mart_sale_lines l
      WHERE l.fuel_sale_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM mart_sale_voids v WHERE v.sale_id = l.sale_id)
     UNION ALL
     SELECT NULL AS fuel_sale_id, m.lines FROM mart_sales m
      WHERE m.lines LIKE '%"fuel_sale_id":"%'
        AND NOT EXISTS (SELECT 1 FROM mart_sale_voids v WHERE v.sale_id = m.id)`,
  );
  const used = new Set<string>();
  for (const row of rows) {
    if (row.fuel_sale_id) used.add(row.fuel_sale_id.toLowerCase());
    if (!row.lines) continue;
    try {
      for (const line of JSON.parse(row.lines) as { fuel_sale_id?: string | null }[])
        if (line.fuel_sale_id) used.add(line.fuel_sale_id.toLowerCase());
    } catch {
      // A row that does not parse was never written by this app.
    }
  }
  return used;
}

/**
 * BR-MRT-04: each till's takings by method. Card and transfer are net of what was refunded that way
 * (TODO(PRD-GAP), as the server's TillCloseService).
 */
export function takingsByTill(
  paid: readonly Record<string, string | null>[],
  refunds: readonly Record<string, string | null>[],
): Map<string, TillTakings> {
  const byTill = new Map<string, TillTakings>();
  const of = (tillId: string) => {
    const found = byTill.get(tillId) ?? { ...NO_TAKINGS };
    byTill.set(tillId, found);
    return found;
  };
  const parse = (text: string | null) => {
    if (!text) return [];
    try {
      return JSON.parse(text) as { method?: string; amount_kobo?: string }[];
    } catch {
      return [];
    }
  };
  for (const sale of paid) {
    const server = parse(sale.rows ?? null).filter((row) => row.method);
    const payments = server.length > 0 ? server : parse(sale.payments ?? null);
    const till = of(String(sale.till_session_id));
    for (const payment of payments) {
      const amount = big(payment.amount_kobo);
      if (payment.method === 'cash') till.cashKobo += amount;
      else if (payment.method === 'card') till.cardKobo += amount;
      else if (payment.method === 'transfer') till.transferKobo += amount;
    }
  }
  for (const refund of refunds) {
    const till = of(String(refund.till_session_id));
    const amount = big(refund.refund_kobo);
    if (refund.refund_method === 'cash') till.cashRefundsKobo += amount;
    else if (refund.refund_method === 'card') till.cardKobo -= amount;
    else if (refund.refund_method === 'transfer') till.transferKobo -= amount;
  }
  return byTill;
}

/** Each terminal once, by name; the newest spelling of it. */
function terminalNames(labels: readonly string[]): string[] {
  const names = new Map<string, string>();
  for (const label of labels) {
    const key = label.trim().toLowerCase();
    if (!names.has(key)) names.set(key, label.trim());
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

function parseRates(text: string | null): VatRate[] {
  if (!text) return [];
  try {
    const rows = JSON.parse(text) as { rateBp: number; effectiveAt: string }[];
    return rows.map((row) => ({ rateBp: row.rateBp, effectiveAt: new Date(row.effectiveAt) }));
  } catch {
    return [];
  }
}

/**
 * POS-09: a receipt on this device, by its number, as a return needs it. What came back counts the
 * server's return lines, and this device's returns not yet back from the server by their own lines.
 * An older receipt, of a till the device no longer keeps, is looked up on the server (receiptToReturn).
 */
export async function findReceipt(
  db: Pick<TillDb, 'getAll'>,
  receiptNo: string,
): Promise<ReceiptForReturn | null> {
  const [sale] = await db.getAll<Record<string, string | number | null>>(
    `SELECT s.id, s.receipt_no, s.total_kobo, s.sold_at,
            EXISTS (SELECT 1 FROM mart_sale_voids v WHERE v.sale_id = s.id) AS voided
       FROM mart_sales s WHERE upper(s.receipt_no) = upper(?) LIMIT 1`,
    [receiptNo.trim()],
  );
  if (!sale) return null;
  const saleId = String(sale.id);
  const lines = await db.getAll<Record<string, string | number | null>>(
    `SELECT l.id, l.product_id, p.name, l.unit_name, l.factor_milli, l.quantity_milli, l.net_kobo,
            l.vat_kobo, l.promotion_id, l.fuel_sale_id
       FROM mart_sale_lines l LEFT JOIN products p ON p.id = l.product_id
      WHERE l.sale_id = ? ORDER BY l.line_no`,
    [saleId],
  );
  const back = await db.getAll<{ sale_line_id: string; quantity_milli: string }>(
    'SELECT sale_line_id, quantity_milli FROM mart_return_lines WHERE sale_line_id IN (SELECT id FROM mart_sale_lines WHERE sale_id = ?)',
    [saleId],
  );
  const returned = await ownReturned(db, saleId);
  back.forEach((row) =>
    returned.set(
      row.sale_line_id,
      (returned.get(row.sale_line_id) ?? 0n) + big(row.quantity_milli),
    ),
  );
  const methods = await db.getAll<{ method: string }>(
    'SELECT DISTINCT method FROM mart_sale_payments WHERE sale_id = ?',
    [saleId],
  );
  return {
    saleId,
    receiptNo: String(sale.receipt_no ?? ''),
    totalKobo: big(sale.total_kobo),
    soldAt: String(sale.sold_at ?? ''),
    pending: (await queuedIds(db)).has(saleId.toLowerCase()) || lines.length === 0,
    voided: Boolean(Number(sale.voided)),
    lines: lines.map((row) => ({
      id: String(row.id),
      productId: String(row.product_id),
      name: String(row.name ?? ''),
      unitName: String(row.unit_name ?? ''),
      factorMilli: row.factor_milli === null ? 1000n : big(row.factor_milli),
      quantityMilli: big(row.quantity_milli),
      netKobo: big(row.net_kobo),
      vatKobo: big(row.vat_kobo),
      returnedMilli: returned.get(String(row.id)) ?? 0n,
      promotionId: row.promotion_id === null ? null : String(row.promotion_id),
      withFuel: row.fuel_sale_id !== null,
    })),
    methods: methods.map((row) => row.method),
  };
}

/** POS-09: what this device's own returns of a sale, not yet back from the server, take back, by line. */
async function ownReturned(db: Pick<TillDb, 'getAll'>, saleId: string) {
  const own = await db.getAll<{ lines: string | null }>(
    `SELECT r.lines FROM mart_returns r WHERE r.sale_id = ? AND r.lines IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM mart_return_lines x WHERE x.return_id = r.id)`,
    [saleId],
  );
  const returned = new Map<string, bigint>();
  for (const row of own) {
    try {
      const parsed = JSON.parse(row.lines!) as { sale_line_id: string; quantity_milli: string }[];
      for (const line of parsed)
        returned.set(
          line.sale_line_id,
          (returned.get(line.sale_line_id) ?? 0n) + big(line.quantity_milli),
        );
    } catch {
      // A row that does not parse was never uploaded by this app.
    }
  }
  return returned;
}

/** POS-09: an older receipt read from the server; null when the server has none at this station. */
export type ServerReceipt = (receiptNo: string) => Promise<ReceiptForReturnAnswer | null>;

/**
 * POS-09: a receipt on this device, or else, when `server` is given (signed in online), on the server.
 * What this device's unsent returns of it take back is counted too.
 */
export async function receiptToReturn(
  db: Pick<TillDb, 'getAll'>,
  receiptNo: string,
  server?: ServerReceipt,
): Promise<ReceiptForReturn | null> {
  const here = await findReceipt(db, receiptNo);
  if (here || !server) return here;
  const answer = await server(receiptNo.trim());
  if (!answer) return null;
  return fromServer(answer, await ownReturned(db, answer.saleId));
}

/** POS-09: the server's answer as the return screen reads a receipt. */
export function fromServer(
  answer: ReceiptForReturnAnswer,
  own: Map<string, bigint> = new Map(),
): ReceiptForReturn {
  return {
    saleId: answer.saleId,
    receiptNo: answer.receiptNo,
    totalKobo: BigInt(answer.totalKobo),
    soldAt: answer.soldAt,
    pending: false,
    voided: answer.voided,
    lines: answer.lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      name: line.name,
      unitName: line.unitName,
      factorMilli: BigInt(line.factorMilli),
      quantityMilli: BigInt(line.quantityMilli),
      netKobo: BigInt(line.netKobo),
      vatKobo: BigInt(line.vatKobo),
      returnedMilli: BigInt(line.returnedMilli) + (own.get(line.id) ?? 0n),
      promotionId: line.promotionId,
      withFuel: line.withFuel,
    })),
    methods: answer.methods,
  };
}

/** POS-08: keeps what the sync token said about this device; called whenever a token comes. */
export async function rememberTillDevice(db: TillDb, info: TillDeviceInfo | undefined) {
  if (!info) return;
  await db.writeTransaction(async (tx) => {
    const [row] = await tx.getAll<{ last_seq: number | null }>(
      'SELECT last_seq FROM till_device WHERE id = ?',
      [DEVICE_ROW],
    );
    // A reinstalled app knows nothing: the server's last number keeps it from repeating one.
    const lastSeq = Math.max(row?.last_seq ?? 0, info.lastReceiptSeq ?? 0);
    // Local-only tables are views with triggers: replace the row by deleting it first (as device_clock).
    await tx.execute('DELETE FROM till_device WHERE id = ?', [DEVICE_ROW]);
    await tx.execute(
      'INSERT INTO till_device (id, code, last_seq, vat_rates) VALUES (?, ?, ?, ?)',
      [DEVICE_ROW, info.deviceCode, lastSeq, JSON.stringify(info.vatRates)],
    );
  });
}

/**
 * POS-08: the next receipt number of this device, taken before the sale is saved so two sales never
 * share one (a sale that is then not saved leaves a gap, which is allowed). Two offline phones at one
 * station never make the same number: each has its own device code. Null before the first sync token.
 */
export async function takeReceiptNumber(
  db: TillDb,
  stationCode: string,
): Promise<{ receiptNo: string; seq: number } | null> {
  return db.writeTransaction(async (tx) => {
    const [row] = await tx.getAll<{ code: number | null; last_seq: number | null }>(
      'SELECT code, last_seq FROM till_device WHERE id = ?',
      [DEVICE_ROW],
    );
    if (!row || row.code === null) return null;
    const seq = nextReceiptSeq(row.last_seq, null);
    await tx.execute('UPDATE till_device SET last_seq = ? WHERE id = ?', [seq, DEVICE_ROW]);
    return { receiptNo: receiptNumber(stationCode, row.code, seq), seq };
  });
}

/** POS-10: parks a sale; refused past MAX_PARKED_SALES for this till. */
export async function parkSale(
  db: TillDb,
  id: string,
  sale: { tillId: string; cashierId: string; cart: Cart; at: Date },
): Promise<'parked' | 'full'> {
  return db.writeTransaction(async (tx) => {
    const [count] = await tx.getAll<{ n: number }>(
      'SELECT count(*) AS n FROM parked_sales WHERE till_session_id = ?',
      [sale.tillId],
    );
    if (Number(count?.n ?? 0) >= MAX_PARKED_SALES) return 'full';
    await tx.execute(
      'INSERT INTO parked_sales (id, till_session_id, cashier_id, parked_at, cart) VALUES (?, ?, ?, ?, ?)',
      [id, sale.tillId, sale.cashierId, sale.at.toISOString(), cartToJson(sale.cart)],
    );
    return 'parked';
  });
}

/** POS-10: a resumed parked sale leaves the list. */
export async function unparkSale(db: TillDb, id: string) {
  await db.writeTransaction((tx) => tx.execute('DELETE FROM parked_sales WHERE id = ?', [id]));
}

/** POS-07: the printer this phone uses; null when none was chosen. */
async function readPrinter(db: Pick<TillDb, 'getAll'>): Promise<PrinterChoice | null> {
  const [printer] = await db.getAll<Record<string, string | number | null>>(
    'SELECT address, name, paper, logo FROM till_printer WHERE id = ?',
    [PRINTER_ROW],
  );
  if (!printer?.address) return null;
  return {
    address: String(printer.address),
    name: String(printer.name ?? printer.address),
    paper: Number(printer.paper) === 80 ? 80 : 58,
    logo: printer.logo === null ? null : String(printer.logo),
  };
}

/** POS-07: keeps the printer this phone uses, or forgets it. */
export async function choosePrinter(db: TillDb, choice: PrinterChoice | null) {
  await db.writeTransaction(async (tx) => {
    await tx.execute('DELETE FROM till_printer WHERE id = ?', [PRINTER_ROW]);
    if (!choice) return;
    await tx.execute(
      'INSERT INTO till_printer (id, address, name, paper, logo) VALUES (?, ?, ?, ?, ?)',
      [PRINTER_ROW, choice.address, choice.name, choice.paper, choice.logo],
    );
  });
}

/** The till's reads and its device-only writes, as the till screens see them. */
export interface TillStore {
  /** Calls `onChange` now and whenever the till's tables change; returns the unsubscribe. */
  watch(onChange: (snapshot: TillSnapshot) => void): () => void;
  /** POS-08: this device's next receipt number; null before its first sync token. */
  takeReceiptNumber(stationCode: string): Promise<{ receiptNo: string; seq: number } | null>;
  /** POS-10. */
  park(sale: {
    tillId: string;
    cashierId: string;
    cart: Cart;
    at: Date;
  }): Promise<'parked' | 'full'>;
  unpark(id: string): Promise<void>;
  /**
   * POS-09: a receipt on this device by its number, or else on the server when `server` is given;
   * null when there is none.
   */
  receipt(receiptNo: string, server?: ServerReceipt): Promise<ReceiptForReturn | null>;
  /** POS-07: a sale of this phone as its receipt, for a reprint; null when it is not here. */
  savedReceipt(saleId: string, snapshot: TillSnapshot): Promise<ReceiptData | null>;
  /** POS-07. */
  choosePrinter(choice: PrinterChoice | null): Promise<void>;
  /** SHF-15: the printer and the receipt header alone, for a report printed away from the till. */
  printing?(): Promise<Pick<TillSnapshot, 'printer' | 'header'>>;
  /** POS-12: what a shift's forecourt sales took, from every till of it here, open or closed. */
  shopTakings?(shiftId: string): Promise<ShopTakings>;
}

/** The real one, on the device's PowerSync database. */
export function sqliteTillStore(db: TillDb): TillStore {
  const read = tillReader(db);
  return {
    async shopTakings(shiftId) {
      return (await readShopTakings(db)).get(shiftId) ?? NO_SHOP_TAKINGS;
    },
    watch(onChange) {
      let live = true;
      const emit = inOrder(
        () =>
          read().catch((error: unknown) => {
            reportError(error, 'till.read');
            return EMPTY_TILL;
          }),
        (snapshot) => {
          if (live) onChange(snapshot);
        },
      );
      emit();
      const abort = new AbortController();
      db.onChangeWithCallback(
        {
          onChange: (event) => {
            read.changed(event?.changedTables);
            emit();
          },
        },
        { tables: TILL_TABLES, signal: abort.signal },
      );
      return () => {
        live = false;
        abort.abort();
      };
    },
    takeReceiptNumber: (stationCode) => takeReceiptNumber(db, stationCode),
    park: (sale) => parkSale(db, newId(), sale),
    unpark: (id) => unparkSale(db, id),
    receipt: (receiptNo, server) => receiptToReturn(db, receiptNo, server),
    savedReceipt: (saleId, snapshot) =>
      savedReceipt(db, saleId, snapshot.catalogue, snapshot.vatRates, snapshot.header),
    choosePrinter: (choice) => choosePrinter(db, choice),
    async printing() {
      const [here] = await db.getAll<{ id: string }>('SELECT id FROM stations LIMIT 1');
      return { printer: await readPrinter(db), header: await readHeader(db, here?.id ?? '') };
    },
  };
}

/** For tests and previews: keeps the till in memory. */
export function memoryTillStore(
  initial: Partial<TillSnapshot> = {},
  lastSeq = 0,
  receipts: ReceiptForReturn[] = [],
  saved: Record<string, ReceiptData> = {},
) {
  let snapshot: TillSnapshot = { ...EMPTY_TILL, ...initial };
  let seq = lastSeq;
  const listeners = new Set<(snapshot: TillSnapshot) => void>();
  const store = {
    get snapshot() {
      return snapshot;
    },
    set(next: Partial<TillSnapshot>) {
      snapshot = { ...snapshot, ...next };
      listeners.forEach((listener) => listener(snapshot));
    },
    watch(onChange: (snapshot: TillSnapshot) => void) {
      listeners.add(onChange);
      onChange(snapshot);
      return () => {
        listeners.delete(onChange);
      };
    },
    async takeReceiptNumber(stationCode: string) {
      if (snapshot.deviceCode === null) return null;
      seq = nextReceiptSeq(seq, null);
      return { receiptNo: receiptNumber(stationCode, snapshot.deviceCode, seq), seq };
    },
    async park(sale: { tillId: string; cashierId: string; cart: Cart; at: Date }) {
      if (snapshot.parked.filter((p) => p.tillId === sale.tillId).length >= MAX_PARKED_SALES)
        return 'full' as const;
      store.set({
        parked: [
          ...snapshot.parked,
          {
            id: newId(),
            tillId: sale.tillId,
            cashierId: sale.cashierId,
            parkedAt: sale.at.toISOString(),
            cart: sale.cart,
          },
        ],
      });
      return 'parked' as const;
    },
    async unpark(id: string) {
      store.set({ parked: snapshot.parked.filter((p) => p.id !== id) });
    },
    async receipt(receiptNo: string, server?: ServerReceipt) {
      const wanted = receiptNo.trim().toUpperCase();
      const here = receipts.find((each) => each.receiptNo.toUpperCase() === wanted);
      if (here || !server) return here ?? null;
      const answer = await server(receiptNo.trim());
      return answer ? fromServer(answer) : null;
    },
    async savedReceipt(saleId: string) {
      return saved[saleId] ?? null;
    },
    async choosePrinter(choice: PrinterChoice | null) {
      store.set({ printer: choice });
    },
    async printing() {
      return { printer: snapshot.printer, header: snapshot.header };
    },
  };
  return store;
}
