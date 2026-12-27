import { receiptEmailUpload } from '@dip-ledger/contracts';
import {
  tillTotals,
  vatRateAt,
  type ReceiptData,
  type ReceiptItem,
  type ReceiptPayment,
  type TillPaymentMethod,
  type TillTotals,
  type VatRate,
} from '@dip-ledger/domain';
import type { Cart } from './cart';
import type { TillCatalogue } from './catalogue';
import type { TillDb } from './till-store';

// POS-07, POS-13: what a receipt printed on the phone says, from the cart at the sale, or from the stored
// sale for a reprint. The layout is @dip-ledger/domain's receiptLayout, the same as the emailed one.

/** POS-13: the address typed for one receipt: null when left empty, false when it is not an address. */
export function receiptEmail(text: string): string | null | false {
  const trimmed = text.trim();
  if (!trimmed) return null;
  return receiptEmailUpload.shape.email.safeParse(trimmed).success ? trimmed : false;
}

/** The top and bottom of a receipt, from the synced tenant and station. */
export interface ReceiptHeader {
  businessName: string;
  stationName: string;
  footer: string | null;
  /** The logo's storage key: a change means the printer's copy is made again. */
  logoKey: string | null;
}

export const NO_HEADER: ReceiptHeader = {
  businessName: '',
  stationName: '',
  footer: null,
  logoKey: null,
};

const METHODS: readonly string[] = ['cash', 'card', 'transfer'];

const big = (value: unknown): bigint => {
  if (value === null || value === undefined || value === '') return 0n;
  try {
    return BigInt(value as string | number);
  } catch {
    return 0n;
  }
};

/**
 * TODO(PRD-GAP): POS-07 lists the logo, station, cashier, items, VAT, payments and number. The address and
 * TIN are not synced to phones, so the printed receipt leaves them out; the emailed one has them.
 */
export async function readHeader(
  db: Pick<TillDb, 'getAll'>,
  stationId: string,
): Promise<ReceiptHeader> {
  const [tenant] = await db.getAll<{
    name: string | null;
    receipt_footer: string | null;
    logo: string | null;
  }>('SELECT name, receipt_footer, logo FROM tenants LIMIT 1');
  const [station] = await db.getAll<{ name: string | null }>(
    'SELECT name FROM stations WHERE id = ?',
    [stationId],
  );
  return {
    businessName: tenant?.name ?? '',
    stationName: station?.name ?? '',
    footer: tenant?.receipt_footer ?? null,
    logoKey: tenant?.logo ?? null,
  };
}

/** POS-07: the receipt of a sale just made, from its cart and totals. */
export function cartReceipt(
  cart: Cart,
  totals: TillTotals,
  sale: { receiptNo: string; soldAt: Date; cashierName: string; header: ReceiptHeader },
): ReceiptData {
  return {
    businessName: sale.header.businessName,
    stationName: sale.header.stationName,
    footer: sale.header.footer,
    receiptNo: sale.receiptNo,
    soldAt: sale.soldAt,
    cashierName: sale.cashierName,
    items: cart.lines.map((line, index) => {
      const charged = totals.lines[index]!;
      return {
        name: line.item.name,
        unitName: line.item.unitName,
        quantityMilli: line.quantityMilli,
        unitPriceKobo: line.unitPriceKobo,
        grossKobo: charged.grossKobo,
        discountKobo: charged.lineDiscountKobo + charged.saleDiscountKobo,
        netKobo: charged.netKobo,
        vatRateBp: charged.vatRateBp,
        vatKobo: charged.vatKobo,
      };
    }),
    grossKobo: totals.grossKobo,
    discountKobo: totals.discountKobo,
    totalKobo: totals.totalKobo,
    vatKobo: totals.vatKobo,
    payments: cart.payments.map((payment) => ({
      method: payment.method,
      amountKobo: payment.amountKobo,
      tenderedKobo: payment.tenderedKobo,
    })),
  };
}

interface JsonLine {
  product_id: string;
  unit_id: string | null;
  quantity_milli: string;
  unit_price_kobo: string;
  line_discount_kobo: string;
}
interface JsonPayment {
  method: string;
  amount_kobo: string;
  tendered_kobo: string | null;
}

function parse<T>(text: string | null | undefined): T[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

const payment = (row: {
  method: string;
  amount_kobo: unknown;
  tendered_kobo: unknown;
}): ReceiptPayment | null =>
  METHODS.includes(row.method)
    ? {
        method: row.method as TillPaymentMethod,
        amountKobo: big(row.amount_kobo),
        tenderedKobo:
          row.tendered_kobo === null || row.tendered_kobo === undefined
            ? null
            : big(row.tendered_kobo),
      }
    : null;

/**
 * POS-07: a sale on this phone as its receipt, for a reprint: the server's lines once they came down,
 * else the sale as this phone saved it, worked out with the same maths. Null when the sale is not here.
 */
export async function savedReceipt(
  db: Pick<TillDb, 'getAll'>,
  saleId: string,
  catalogue: TillCatalogue,
  vatRates: readonly VatRate[],
  header: ReceiptHeader,
): Promise<ReceiptData | null> {
  const [sale] = await db.getAll<Record<string, string | null>>(
    `SELECT s.receipt_no, s.sold_at, s.sale_discount_kobo, s.lines, s.payments, t.cashier_name
       FROM mart_sales s LEFT JOIN till_sessions t ON t.id = s.till_session_id
      WHERE s.id = ?`,
    [saleId],
  );
  if (!sale) return null;
  const soldAt = new Date(sale.sold_at ?? '');
  const base = {
    businessName: header.businessName,
    stationName: header.stationName,
    footer: header.footer,
    receiptNo: sale.receipt_no ?? '',
    soldAt,
    cashierName: sale.cashier_name ?? '',
    reprint: true,
  };
  const rows = await db.getAll<Record<string, string | number | null>>(
    `SELECT l.unit_name, l.quantity_milli, l.unit_price_kobo, l.gross_kobo, l.line_discount_kobo,
            l.sale_discount_kobo, l.net_kobo, l.vat_rate_bp, l.vat_kobo, p.name, r.name AS promotion
       FROM mart_sale_lines l
       LEFT JOIN products p ON p.id = l.product_id
       LEFT JOIN promotions r ON r.id = l.promotion_id
      WHERE l.sale_id = ? ORDER BY l.line_no`,
    [saleId],
  );
  const paid = await db.getAll<{
    method: string;
    amount_kobo: string;
    tendered_kobo: string | null;
  }>(
    'SELECT method, amount_kobo, tendered_kobo FROM mart_sale_payments WHERE sale_id = ? ORDER BY id',
    [saleId],
  );
  const payments = (paid.length > 0 ? paid : parse<JsonPayment>(sale.payments))
    .map(payment)
    .filter((each): each is ReceiptPayment => each !== null);

  if (rows.length > 0) {
    const items: ReceiptItem[] = rows.map((row) => ({
      name: String(row.name ?? ''),
      unitName: String(row.unit_name ?? ''),
      quantityMilli: big(row.quantity_milli),
      unitPriceKobo: big(row.unit_price_kobo),
      grossKobo: big(row.gross_kobo),
      discountKobo: big(row.line_discount_kobo) + big(row.sale_discount_kobo),
      netKobo: big(row.net_kobo),
      vatRateBp: Number(row.vat_rate_bp ?? 0),
      vatKobo: big(row.vat_kobo),
      promotion: row.promotion === null ? null : String(row.promotion),
    }));
    const sum = (pick: (item: ReceiptItem) => bigint) =>
      items.reduce((total, item) => total + pick(item), 0n);
    return {
      ...base,
      items,
      grossKobo: sum((item) => item.grossKobo),
      discountKobo: sum((item) => item.discountKobo),
      totalKobo: sum((item) => item.netKobo),
      vatKobo: sum((item) => item.vatKobo),
      payments,
    };
  }

  // Not yet on the server: the sale as saved here, priced as the till priced it.
  const lines = parse<JsonLine>(sale.lines).flatMap((line) => {
    const item = catalogue.item(line.product_id, line.unit_id ?? null);
    return item ? [{ line, item }] : [];
  });
  if (lines.length === 0) return null;
  const totals = tillTotals(
    lines.map(({ line, item }) => ({
      quantityMilli: big(line.quantity_milli),
      unitPriceKobo: big(line.unit_price_kobo),
      lineDiscountKobo: big(line.line_discount_kobo),
      vatStatus: item.vatStatus,
    })),
    big(sale.sale_discount_kobo),
    vatRateAt(vatRates, soldAt),
  );
  return {
    ...base,
    items: lines.map(({ line, item }, index) => {
      const charged = totals.lines[index]!;
      return {
        name: item.name,
        unitName: item.unitName,
        quantityMilli: big(line.quantity_milli),
        unitPriceKobo: big(line.unit_price_kobo),
        grossKobo: charged.grossKobo,
        discountKobo: charged.lineDiscountKobo + charged.saleDiscountKobo,
        netKobo: charged.netKobo,
        vatRateBp: charged.vatRateBp,
        vatKobo: charged.vatKobo,
      };
    }),
    grossKobo: totals.grossKobo,
    discountKobo: totals.discountKobo,
    totalKobo: totals.totalKobo,
    vatKobo: totals.vatKobo,
    payments,
  };
}
