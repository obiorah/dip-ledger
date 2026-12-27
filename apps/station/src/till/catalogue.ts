import {
  BASE_FACTOR_MILLI,
  packPriceKobo,
  priceInForce,
  type PriceRecord,
  type VatStatus,
} from '@dip-ledger/domain';

// POS-02 to POS-04: the mart catalogue as the till uses it, from the device's synced copy. Built once
// and again only when the catalogue changes, so a scan is one look-up in a Map (POS-02: under 300 ms on a
// 2 GB phone with 3,000 items).

/** A mart item and one way it is sold: its base unit, or one of its packs. */
export interface TillItem {
  productId: string;
  name: string;
  sku: string | null;
  /** The unit stock is kept in, such as "piece" or "litre" (BR-MRT-02). */
  baseUnit: string;
  vatStatus: VatStatus;
  /** POS-12: an attendant may sell it from the forecourt. */
  forecourt: boolean;
  /** The pack, or null for the base unit. */
  unitId: string | null;
  unitName: string;
  /** Thousandths of the base unit in one: 1000 for the base unit itself. */
  factorMilli: bigint;
}

/** A row of the device's products table, as the till reads it. */
export interface ProductRow {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  vat_status: string;
  forecourt: number | null;
  archived_at: string | null;
}

export interface UnitRow {
  id: string;
  product_id: string;
  name: string;
  factor_milli: number | string;
  archived_at: string | null;
}

export interface BarcodeRow {
  product_id: string;
  code: string;
}

export interface TillCatalogue {
  /** Every item in its base unit, A to Z, for search. */
  items: readonly TillItem[];
  /** POS-02: the item a barcode names, or null for an unknown code (POS-04). */
  byBarcode(code: string): TillItem | null;
  /** The item in its base unit or one of its packs. */
  item(productId: string, unitId: string | null): TillItem | null;
  /** The item's packs, base unit first. */
  unitsOf(productId: string): readonly TillItem[];
  /** POS-02: by name or SKU, the best matches first. */
  search(text: string, limit?: number): TillItem[];
}

const VAT_STATUSES: readonly string[] = ['standard', 'zero_rated', 'exempt'];

/** POS-02: indexes the synced mart items, their packs and barcodes. Archived ones are left out. */
export function buildCatalogue(
  products: readonly ProductRow[],
  units: readonly UnitRow[],
  barcodes: readonly BarcodeRow[],
): TillCatalogue {
  const base = new Map<string, TillItem>();
  for (const row of products) {
    if (row.archived_at) continue;
    base.set(row.id, {
      productId: row.id,
      name: row.name,
      sku: row.sku,
      baseUnit: row.unit,
      // A5: an item not marked otherwise carries VAT.
      vatStatus: (VAT_STATUSES.includes(row.vat_status) ? row.vat_status : 'standard') as VatStatus,
      forecourt: Boolean(row.forecourt),
      unitId: null,
      unitName: row.unit,
      factorMilli: BASE_FACTOR_MILLI,
    });
  }
  const packs = new Map<string, TillItem[]>();
  const pack = new Map<string, TillItem>();
  for (const row of units) {
    const item = base.get(row.product_id);
    if (!item || row.archived_at) continue;
    const each: TillItem = {
      ...item,
      unitId: row.id,
      unitName: row.name,
      factorMilli: BigInt(row.factor_milli),
    };
    pack.set(row.id, each);
    packs.set(row.product_id, [...(packs.get(row.product_id) ?? []), each]);
  }
  const codes = new Map<string, TillItem>();
  for (const row of barcodes) {
    const item = base.get(row.product_id);
    if (item) codes.set(row.code.trim(), item);
  }
  const items = [...base.values()].sort((a, b) => a.name.localeCompare(b.name));
  const folded = items.map((item) => ({
    item,
    name: item.name.toLowerCase(),
    sku: item.sku?.toLowerCase() ?? '',
  }));
  return {
    items,
    byBarcode: (code) => codes.get(code.trim()) ?? null,
    item: (productId, unitId) =>
      unitId === null ? (base.get(productId) ?? null) : (pack.get(unitId) ?? null),
    unitsOf: (productId) => {
      const item = base.get(productId);
      return item ? [item, ...(packs.get(productId) ?? [])] : [];
    },
    search(text, limit = 30) {
      const query = text.trim().toLowerCase();
      if (!query) return [];
      const starts: TillItem[] = [];
      const contains: TillItem[] = [];
      for (const each of folded) {
        if (each.sku === query || each.name.startsWith(query)) starts.push(each.item);
        else if (each.name.includes(query) || (each.sku && each.sku.includes(query)))
          contains.push(each.item);
        if (starts.length >= limit) break;
      }
      return [...starts, ...contains].slice(0, limit);
    },
  };
}

/** POS-12: the items an attendant may sell at the forecourt, those marked so. */
export function forecourtCatalogue(catalogue: TillCatalogue): TillCatalogue {
  const only = (item: TillItem | null) => (item?.forecourt ? item : null);
  return {
    items: catalogue.items.filter((item) => item.forecourt),
    byBarcode: (code) => only(catalogue.byBarcode(code)),
    item: (productId, unitId) => only(catalogue.item(productId, unitId)),
    unitsOf: (productId) => catalogue.unitsOf(productId).filter((item) => item.forecourt),
    search: (text, limit = 30) =>
      catalogue
        .search(text, Number.MAX_SAFE_INTEGER)
        .filter((item) => item.forecourt)
        .slice(0, limit),
  };
}

/**
 * POS-03, BR-MRT-02: the shelf price of an item as sold here now: its pack's own price, or the base
 * unit's times the pack's factor. Null when the item has no price.
 */
export function shelfPriceKobo(
  prices: readonly PriceRecord[],
  item: TillItem,
  stationId: string,
  at: Date,
): bigint | null {
  const priceOf = (unitId: string | null) =>
    priceInForce(prices, item.productId, stationId, at, unitId)?.priceKobo ?? null;
  return packPriceKobo(
    item.unitId === null ? null : priceOf(item.unitId),
    priceOf(null),
    item.factorMilli,
  );
}
