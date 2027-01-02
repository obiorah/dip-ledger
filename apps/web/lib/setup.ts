// SET-01 to SET-14: what the API answers about station setup, the catalogue and prices, and the small
// rules the forms share. Amounts are strings of kobo digits and quantities strings of thousandths,
// because JSON numbers are floating point (BR-NUM-01).
import {
  type DayStart,
  formatNaira,
  formatQuantity,
  parseQuantity,
  type CalibrationRow,
  type FuelUnit,
  type ItemVariant,
  type PriceRecord,
  type RowProblem,
  type StarterCategory,
  type VatStatus,
} from '@dip-ledger/domain';

/** PLT-14: what the owner says about the business, as GET /settings answers it. */
export interface CompanyDetails {
  name: string;
  address: string | null;
  rcNumber: string | null;
  tin: string | null;
  logoUrl: string | null;
  /** HH:MM: of the trading day that runs now. */
  tradingDayStart: string;
  /** PLT-14: a start that counts from a day to come. */
  nextDayStart: { from: string; start: string } | null;
  /** Every start with its first day, for tradingDayOf. */
  tradingDays: DayStart;
  currencyDisplay: 'symbol' | 'code';
  receiptFooter: string | null;
  deviceIdleMinutes: number;
}

/** BR-SHF-11: how the station records its sales. */
export type RecordingMode = 'per_transaction' | 'totals';

export interface StationDetails {
  id: string;
  name: string;
  code: string;
  address: string | null;
  state: string | null;
  lga: string | null;
  gps: { latitude: string; longitude: string } | null;
  nmdpraLicenceNo: string | null;
  recordingMode: RecordingMode;
  archived: boolean;
}

export interface StationInput {
  name: string;
  code: string;
  address: string;
  state: string;
  lga: string;
  gps: { latitude: string; longitude: string } | null;
  nmdpraLicenceNo: string | null;
  recordingMode: RecordingMode;
}

export interface Tank {
  id: string;
  name: string;
  productId: string;
  productName: string;
  unit: string;
  capacityMilli: string;
  lowLevelMilli: string | null;
  lowLevelPercent: number | null;
  deadStockMilli: string;
  archived: boolean;
  calibration: { dipMm: number; volumeMilli: string }[];
}

export interface TankInput {
  name: string;
  capacityMilli: string;
  lowLevel: { milli: string } | { percent: number } | null;
  deadStockMilli: string;
}

export interface Nozzle {
  id: string;
  name: string;
  tankId: string;
  startingMeter: string;
  meterReading: string;
  archived: boolean;
}

export interface NozzleInput {
  name: string;
  tankId: string;
  startingMeter: string;
}

export interface Pump {
  id: string;
  name: string;
  archived: boolean;
  outOfServiceAt: string | null;
  outOfServiceReason: string | null;
  nozzles: Nozzle[];
}

export interface StationSetup {
  station: StationDetails;
  mayEdit: boolean;
  maySetPumpService: boolean;
  tanks: Tank[];
  pumps: Pump[];
}

export interface MeterReset {
  id: string;
  oldReading: string;
  oldFinal: string;
  newStart: string;
  reason: string;
  by: string | null;
  at: string;
  photoUrl: string | null;
}

export interface FuelProduct {
  id: string;
  name: string;
  unit: FuelUnit;
  presetKey: string | null;
  archived: boolean;
}

export interface Named {
  id: string;
  name: string;
  archived: boolean;
}

export interface CatalogueOptions {
  mayEdit: boolean;
  categories: (Named & { starterKey: string | null })[];
  customFields: Named[];
  /** BR-MRT-03: the items kept in litres, which a drum can be opened into. */
  litreItems: { id: string; name: string }[];
  starterCategories: (StarterCategory & { loaded: boolean })[];
}

export interface CatalogueRow {
  id: string;
  name: string;
  brand: string | null;
  sku: string | null;
  unit: string;
  categoryName: string | null;
  vatStatus: VatStatus;
  archived: boolean;
}

export interface CataloguePage {
  total: number;
  mayEdit: boolean;
  items: CatalogueRow[];
}

export interface ItemInput {
  name: string;
  unit: string;
  categoryId: string | null;
  brand: string | null;
  sku: string | null;
  barcodes: string[];
  packs: { name: string; factorMilli: string }[];
  variants: ItemVariant[];
  vatStatus: VatStatus;
  trackExpiry: boolean;
  /** POS-12. */
  forecourt: boolean;
  /** BR-MRT-03: a drum: the item in litres it turns into when opened, and how many litres one holds. */
  opensInto: { productId: string; litresMilli: string } | null;
  reorderLevels: { stationId: string; levelMilli: string }[];
  customFields: Record<string, string>;
}

export interface Item extends ItemInput {
  id: string;
  archived: boolean;
  mayEdit: boolean;
}

export interface ImportCheck {
  items: number;
  problemCount: number;
  problems: RowProblem[];
  /** Rows whose price the importer may not set: they are imported without one. */
  unpricedCount: number;
  unpriced: RowProblem[];
  preview: {
    name: string;
    brand: string | null;
    category: string | null;
    unit: string;
    priceKobo: string | null;
  }[];
}

export interface PriceRow {
  id: string;
  productId: string;
  unitId: string | null;
  stationId: string | null;
  priceKobo: string;
  effectiveAt: string;
  endsAt: string | null;
}

export interface PricedProduct {
  id: string;
  name: string;
  unit: string;
  packs: { id: string; name: string }[];
}

export interface CurrentPrices {
  now: string;
  maySet: boolean;
  stations: { id: string; name: string; mayReturnToCompanyPrice: boolean }[];
  products: PricedProduct[];
  prices: PriceRow[];
}

export interface SetPrice {
  productId: string;
  unitId: string | null;
  /** null = the company price. */
  stationIds: string[] | null;
  priceKobo: string;
  effectiveAt?: string;
  endsAt?: string | null;
}

export interface PriceHistoryFilters {
  productId?: string;
  stationId?: string;
  kind?: 'fuel' | 'mart';
  offset?: number;
}

export interface PriceHistory {
  total: number;
  changes: {
    id: string;
    product: string;
    unit: string;
    station: string | null;
    oldPriceKobo: string | null;
    priceKobo: string;
    effectiveAt: string;
    setBy: string | null;
    setAt: string;
    endsAt: string | null;
    endedBy: string | null;
    cancelledAt: string | null;
    cancelledBy: string | null;
  }[];
}

/** Thousandths as text, e.g. "33,000 litre". */
export function quantity(milli: string, unit?: string): string {
  return unit ? `${formatQuantity(BigInt(milli))} ${unit}` : formatQuantity(BigInt(milli));
}

/** README section 11: a fuel's unit after a quantity, "400.0 L", "12.5 kg". */
const UNIT: Record<string, string> = { litre: 'L', kg: 'kg', scm: 'scm' };
export const unitLabel = (unit: string): string => UNIT[unit] ?? unit;

export function naira(kobo: string): string {
  return `₦${formatNaira(BigInt(kobo))}`;
}

/** A quantity as typed, for the API; throws a message for the person when it is not one. */
export function toMilli(text: string, label: string): string {
  const value = parseQuantity(text.trim());
  if (value === null || value < 0n)
    throw new Error(`${label}: enter a number with at most 3 decimal places.`);
  return value.toString();
}

export function lowLevelText(tank: Pick<Tank, 'lowLevelMilli' | 'lowLevelPercent' | 'unit'>) {
  if (tank.lowLevelMilli !== null) return quantity(tank.lowLevelMilli, tank.unit);
  return tank.lowLevelPercent !== null ? `${tank.lowLevelPercent}% of capacity` : 'No alert';
}

/** "500" is a quantity and "10%" a share of the capacity; empty means no alert. */
export function parseLowLevel(text: string): TankInput['lowLevel'] {
  const value = text.trim();
  if (!value) return null;
  const percent = /^(\d{1,3})\s*%$/.exec(value);
  if (!percent) return { milli: toMilli(value, 'Low-level alert') };
  const share = Number(percent[1]);
  if (share < 1 || share > 100) throw new Error('Low-level alert: use 1% to 100%.');
  return { percent: share };
}

/** A chart as the text box shows it, in the form `parseCalibrationCsv` reads. */
export function chartText(rows: Tank['calibration']): string {
  return rows
    .map((row) => `${row.dipMm},${quantity(row.volumeMilli).replaceAll(',', '')}`)
    .join('\n');
}

export function chartInput(rows: readonly CalibrationRow[]) {
  return rows.map((row) => ({ dipMm: row.dipMm, volumeMilli: row.volumeMilli.toString() }));
}

/** Items typed in one box, separated by commas, semicolons or line breaks. */
export function listOf(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,;\n]/)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

/** The API's price rows in the form the shared rules take (BR-PRC-01). */
export function priceRecords(rows: readonly PriceRow[]): (PriceRecord & { id: string })[] {
  return rows.map((row) => ({
    id: row.id,
    productId: row.productId,
    unitId: row.unitId,
    stationId: row.stationId,
    priceKobo: BigInt(row.priceKobo),
    effectiveAt: new Date(row.effectiveAt),
    endsAt: row.endsAt ? new Date(row.endsAt) : null,
  }));
}

export function historyQuery(filters: PriceHistoryFilters, format: 'json' | 'csv' = 'json') {
  const params = new URLSearchParams();
  if (filters.productId) params.set('productId', filters.productId);
  if (filters.stationId) params.set('stationId', filters.stationId);
  if (filters.kind) params.set('kind', filters.kind);
  if (filters.offset) params.set('offset', String(filters.offset));
  if (format === 'csv') params.set('format', 'csv');
  const text = params.toString();
  return text ? `?${text}` : '';
}
