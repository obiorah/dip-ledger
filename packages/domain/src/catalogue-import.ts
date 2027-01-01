import { parseNaira, parseQuantity } from './money.js';
import { VAT_STATUS_NAMES, type RowProblem, type VatStatus } from './setup-rules.js';

// SET-08: checking a catalogue file. Every row is checked and every problem is reported with its row and
// column, so one pass over the file fixes it. Nothing is created here.

export const IMPORT_COLUMNS = {
  name: 'Name',
  category: 'Category',
  brand: 'Brand',
  sku: 'SKU',
  barcodes: 'Barcodes',
  unit: 'Base unit',
  packs: 'Pack units',
  variants: 'Variants',
  vat: 'VAT status',
  expiry: 'Track expiry',
  price: 'Price (naira)',
} as const;
/** Followed by a station code: one column per station. */
export const REORDER_COLUMN = 'Reorder level: ';

export const MAX_IMPORT_ROWS = 10_000;

export interface ItemVariant {
  size: string | null;
  grade: string | null;
  colour: string | null;
}

export interface ImportedItem {
  name: string;
  /** By name: the import makes the ones that don't exist. */
  category: string | null;
  brand: string | null;
  sku: string | null;
  barcodes: string[];
  unit: string;
  packs: { name: string; factorMilli: bigint }[];
  variants: ItemVariant[];
  vatStatus: VatStatus;
  trackExpiry: boolean;
  reorderLevels: { stationId: string; levelMilli: bigint }[];
  customFields: Record<string, string>;
  /** The company price of one base unit from now on. Null = none given, or not the importer's to set. */
  priceKobo: bigint | null;
}

/** What the tenant already has, for the checks a file can't make on its own. */
export interface ImportContext {
  stations: { id: string; code: string }[];
  customFields: { id: string; name: string }[];
  skus: ReadonlySet<string>;
  barcodes: ReadonlySet<string>;
  /** `itemKey` of every mart item. */
  items: ReadonlySet<string>;
  /** CTO decision, 19 Dec 2026: without price.set a row is imported without its price, and flagged. */
  mayPrice: boolean;
}

/** How a name and brand are compared, so the same file imported twice is caught. */
export function itemKey(name: string, brand: string | null): string {
  return `${name.trim().toLowerCase()}|${(brand ?? '').trim().toLowerCase()}`;
}

export function importHeadings(
  context: Pick<ImportContext, 'stations' | 'customFields'>,
): string[] {
  return [
    ...Object.values(IMPORT_COLUMNS),
    ...context.stations.map((station) => REORDER_COLUMN + station.code),
    ...context.customFields.map((field) => field.name),
  ];
}

export function checkCatalogueRows(
  rows: readonly (readonly string[])[],
  context: ImportContext,
): { items: ImportedItem[]; problems: RowProblem[]; unpriced: RowProblem[] } {
  const problems: RowProblem[] = [];
  const unpriced: RowProblem[] = [];
  const add = (row: number, column: string, message: string) =>
    problems.push({ row, column, message });

  const headings = (rows[0] ?? []).map((cell) => {
    const heading = cell.trim();
    return heading.endsWith('*') ? heading.slice(0, -1).trimEnd() : heading;
  });
  const known = new Map(
    importHeadings(context).map((heading) => [heading.toLowerCase(), heading] as const),
  );
  const columns = new Map<string, number>();
  headings.forEach((heading, i) => {
    if (heading === '') return;
    const match = known.get(heading.toLowerCase());
    if (!match)
      add(1, heading, 'This column is not in the template. Remove it or correct its name.');
    else if (columns.has(match)) add(1, heading, 'This column is there twice.');
    else columns.set(match, i);
  });
  for (const required of [IMPORT_COLUMNS.name, IMPORT_COLUMNS.unit])
    if (!columns.has(required)) add(1, required, 'This column is missing.');
  if (problems.length > 0) return { items: [], problems, unpriced };

  const filled = rows
    .map((cells, i) => ({ cells, row: i + 1 }))
    .slice(1)
    .filter(({ cells }) => cells.some((cell) => cell.trim() !== ''));
  if (filled.length === 0) add(2, IMPORT_COLUMNS.name, 'The file has no items.');
  if (filled.length > MAX_IMPORT_ROWS)
    add(
      MAX_IMPORT_ROWS + 2,
      IMPORT_COLUMNS.name,
      'A file may have at most 10,000 items. Split it into several.',
    );
  if (problems.length > 0) return { items: [], problems, unpriced };

  const items: ImportedItem[] = [];
  const seen = {
    sku: new Map<string, number>(),
    barcode: new Map<string, number>(),
    item: new Map<string, number>(),
  };
  for (const { cells, row } of filled) {
    const text = (column: string) => (cells[columns.get(column) ?? -1] ?? '').trim();
    const optional = (column: string, max = 120): string | null => {
      const value = text(column);
      if (value.length > max) add(row, column, `Use at most ${max} characters.`);
      return value === '' ? null : value;
    };
    /** Refuses a value the tenant already has, or an earlier row of the file has. */
    const unique = (
      taken: ReadonlySet<string>,
      inFile: Map<string, number>,
      key: string,
      column: string,
      what: string,
    ) => {
      const earlier = inFile.get(key);
      if (taken.has(key)) add(row, column, `${what} is already in your catalogue.`);
      else if (earlier !== undefined) add(row, column, `${what} is also on row ${earlier}.`);
      else inFile.set(key, row);
    };

    const name = optional(IMPORT_COLUMNS.name) ?? '';
    const brand = optional(IMPORT_COLUMNS.brand);
    if (name === '') add(row, IMPORT_COLUMNS.name, 'Enter the item name.');
    else
      unique(
        context.items,
        seen.item,
        itemKey(name, brand),
        IMPORT_COLUMNS.name,
        `"${name}"${brand ? ` by ${brand}` : ''}`,
      );
    const unit = optional(IMPORT_COLUMNS.unit, 40) ?? '';
    if (unit === '')
      add(row, IMPORT_COLUMNS.unit, 'Enter the unit you count stock in, e.g. piece.');

    const sku = optional(IMPORT_COLUMNS.sku, 60);
    if (sku) unique(context.skus, seen.sku, sku, IMPORT_COLUMNS.sku, `SKU "${sku}"`);

    const codes = list(text(IMPORT_COLUMNS.barcodes));
    for (const code of codes) {
      if (/^\d(?:\.\d+)?e\+?\d+$/i.test(code))
        add(
          row,
          IMPORT_COLUMNS.barcodes,
          `"${code}" is a barcode your spreadsheet shortened. Format the column as text and type it again.`,
        );
      else if (!isBarcode(code))
        add(
          row,
          IMPORT_COLUMNS.barcodes,
          `"${code.slice(0, 60)}" is not a barcode. Separate several with a semicolon.`,
        );
      else unique(context.barcodes, seen.barcode, code, IMPORT_COLUMNS.barcodes, `Barcode ${code}`);
    }

    const packs: ImportedItem['packs'] = [];
    for (const part of list(text(IMPORT_COLUMNS.packs))) {
      const [packName, factorText, extra] = part.split('=').map((piece) => piece.trim());
      const factorMilli = parseQuantity(factorText ?? '');
      if (!packName || packName.length > 40 || extra !== undefined || !factorMilli)
        add(
          row,
          IMPORT_COLUMNS.packs,
          `"${part}" is not a pack. Write its name and how many base units it holds, e.g. Carton=24.`,
        );
      else if (
        [unit, ...packs.map((pack) => pack.name)].some(
          (other) => other.toLowerCase() === packName.toLowerCase(),
        )
      )
        add(row, IMPORT_COLUMNS.packs, `"${packName}" is there twice.`);
      else packs.push({ name: packName, factorMilli });
    }

    const variants: ItemVariant[] = [];
    for (const part of list(text(IMPORT_COLUMNS.variants))) {
      const variant = parseVariant(part);
      if (!variant)
        add(
          row,
          IMPORT_COLUMNS.variants,
          `"${part}" is not a variant. Write e.g. size=1L, grade=20W-50, colour=Red.`,
        );
      else if (variants.some((other) => variantLabel(other) === variantLabel(variant)))
        add(row, IMPORT_COLUMNS.variants, `"${part}" is there twice.`);
      else variants.push(variant);
    }

    const vatText = text(IMPORT_COLUMNS.vat);
    // PRD assumption A5: mart items carry VAT unless marked otherwise.
    const vat = vatText === '' ? 'standard' : vatStatusFrom(vatText);
    if (!vat) add(row, IMPORT_COLUMNS.vat, 'Use Standard, Zero-rated or Exempt.');

    const expiryText = text(IMPORT_COLUMNS.expiry).toLowerCase();
    const yes = ['yes', 'y', 'true', '1'].includes(expiryText);
    if (!yes && !['', 'no', 'n', 'false', '0'].includes(expiryText))
      add(row, IMPORT_COLUMNS.expiry, 'Use Yes or No.');

    const reorderLevels: ImportedItem['reorderLevels'] = [];
    for (const station of context.stations) {
      const column = REORDER_COLUMN + station.code;
      const value = text(column);
      if (value === '') continue;
      const levelMilli = parseQuantity(value);
      if (levelMilli === null) add(row, column, 'Enter a number, at most 3 decimal places.');
      else reorderLevels.push({ stationId: station.id, levelMilli });
    }

    const priceText = text(IMPORT_COLUMNS.price);
    let priceKobo = priceText === '' ? null : parseNaira(priceText);
    if (priceText !== '' && !priceKobo)
      add(row, IMPORT_COLUMNS.price, 'Enter a price in naira, more than zero, e.g. 1250.50.');
    else if (priceKobo && !context.mayPrice) {
      priceKobo = null;
      unpriced.push({
        row,
        column: IMPORT_COLUMNS.price,
        message: 'You can’t set prices, so this item is imported without one.',
      });
    }

    const customFields: Record<string, string> = {};
    for (const field of context.customFields) {
      const value = optional(field.name, 200);
      if (value) customFields[field.id] = value;
    }

    items.push({
      name,
      category: optional(IMPORT_COLUMNS.category, 60),
      brand,
      sku,
      barcodes: codes,
      unit,
      packs,
      variants,
      vatStatus: vat ?? 'standard',
      trackExpiry: yes,
      reorderLevels,
      customFields,
      priceKobo,
    });
  }
  return { items, problems, unpriced };
}

export function isBarcode(code: string): boolean {
  return /^\S{1,60}$/.test(code) && !code.includes(';');
}

/** "1L · 20W-50 · Red" */
export function variantLabel(variant: ItemVariant): string {
  return [variant.size, variant.grade, variant.colour].filter(Boolean).join(' · ');
}

/** "size=1L, grade=20W-50" as a variant, or null when it is not one. */
export function parseVariant(text: string): ItemVariant | null {
  const variant: ItemVariant = { size: null, grade: null, colour: null };
  for (const part of text.split(',')) {
    const [key, value, extra] = part.split('=').map((piece) => piece.trim());
    const name = key?.toLowerCase() === 'color' ? 'colour' : key?.toLowerCase();
    if (!value || value.length > 40 || extra !== undefined) return null;
    if (name !== 'size' && name !== 'grade' && name !== 'colour') return null;
    if (variant[name] !== null) return null;
    variant[name] = value;
  }
  return variant;
}

function vatStatusFrom(text: string): VatStatus | null {
  const plain = text.toLowerCase().replace(/[\s_-]+/g, ' ');
  for (const [status, name] of Object.entries(VAT_STATUS_NAMES) as [VatStatus, string][])
    if (plain === name.toLowerCase().replace('-', ' ')) return status;
  return null;
}

const list = (text: string) =>
  text
    .split(/[;\n]/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
