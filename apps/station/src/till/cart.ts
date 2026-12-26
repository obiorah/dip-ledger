import {
  changeKobo,
  isSellableQuantity,
  lineAmountKobo,
  parseNaira,
  paymentsSettle,
  percentDiscountKobo,
  quantityStepMilli,
  saleDiscountNeedsManager,
  tillTotals,
  type TillLineInput,
  type TillPayment,
  type TillPaymentMethod,
  type TillTotals,
} from '@dip-ledger/domain';
import type { MartSaleLineUpload, MartSalePaymentUpload } from '@dip-ledger/contracts';
import type { TillItem } from './catalogue';

// POS-02 to POS-05, POS-10: a sale being rung up. Pure, so the screen, a parked sale and the tests
// share it. The totals come from @dip-ledger/domain, the same maths the server checks the sale with.

export interface CartLine {
  /** The sale line's id, made on the device. */
  id: string;
  item: TillItem;
  /** In the unit sold, thousandths. */
  quantityMilli: bigint;
  /** The shelf price when it was rung up, VAT included. */
  unitPriceKobo: bigint;
  /** POS-06: taken off this line; missing in a sale parked before discounts. */
  discountKobo?: bigint;
}

export interface CartPayment {
  id: string;
  method: TillPaymentMethod;
  amountKobo: bigint;
  /** Cash: what was handed over. */
  tenderedKobo: bigint | null;
  reference: string | null;
}

export interface Cart {
  lines: CartLine[];
  payments: CartPayment[];
  /** POS-06: taken off the whole sale, after the line discounts. */
  saleDiscountKobo?: bigint;
  /** POS-06: the manager whose PIN allowed the discounts as they are now. */
  approvedBy?: string | null;
}

export const EMPTY_CART: Cart = { lines: [], payments: [] };

const ONE = 1000n;

/** POS-03: the step one tap of + or − moves a line by: 0.1 L for open-drum litres, else one. */
export function stepOf(item: TillItem): bigint {
  return quantityStepMilli(item.baseUnit, item.factorMilli) === ONE ? ONE : ONE / 10n;
}

/**
 * POS-02: adds one of an item at its shelf price; the same item, pack and price again adds to its line.
 * A litre item adds one litre; its + and − then move by 0.1 L.
 */
export function addItem(cart: Cart, item: TillItem, priceKobo: bigint, newId: () => string): Cart {
  const same = cart.lines.find(
    (line) =>
      line.item.productId === item.productId &&
      line.item.unitId === item.unitId &&
      line.unitPriceKobo === priceKobo,
  );
  if (same) return setQuantity(cart, same.id, same.quantityMilli + ONE);
  return {
    ...changed(cart),
    lines: [...cart.lines, { id: newId(), item, quantityMilli: ONE, unitPriceKobo: priceKobo }],
  };
}

/**
 * A change to what is sold clears the payments, and the manager's approval, which was for the sale
 * as it was. A sale discount goes when it would be more than what is left to take it from.
 */
function changed(cart: Cart, lines = cart.lines): Cart {
  const left = lines.reduce((sum, line) => sum + grossOf(line) - (line.discountKobo ?? 0n), 0n);
  const sale = cart.saleDiscountKobo ?? 0n;
  return {
    lines,
    payments: [],
    saleDiscountKobo: sale > left ? 0n : sale,
    approvedBy: null,
  };
}

const grossOf = (line: CartLine) => lineAmountKobo(line.quantityMilli, line.unitPriceKobo);

/**
 * POS-03: a new quantity; nothing, or less, takes the line off. A change clears the payments. A line
 * discount larger than the new line amount goes.
 */
export function setQuantity(cart: Cart, lineId: string, quantityMilli: bigint): Cart {
  const line = cart.lines.find((each) => each.id === lineId);
  if (!line) return cart;
  if (quantityMilli <= 0n) return removeLine(cart, lineId);
  if (!isSellableQuantity(quantityMilli, stepOf(line.item))) return cart;
  return changed(
    cart,
    cart.lines.map((each) => {
      if (each.id !== lineId) return each;
      const next = { ...each, quantityMilli };
      return (next.discountKobo ?? 0n) > grossOf(next) ? { ...next, discountKobo: 0n } : next;
    }),
  );
}

export function removeLine(cart: Cart, lineId: string): Cart {
  return changed(
    cart,
    cart.lines.filter((line) => line.id !== lineId),
  );
}

/**
 * POS-06: a discount as typed: "10%" is a share of the amount, anything else naira. Null when it is not
 * one, or is more than the amount.
 */
export function parseDiscount(text: string, amountKobo: bigint): bigint | null {
  const typed = text.trim();
  const percent = typed.endsWith('%');
  // Percent as typed in hundredths is basis points: "12.5" is 1250.
  const value = parseNaira(percent ? typed.slice(0, -1) : typed);
  if (value === null || value < 0n) return null;
  if (percent && value > 10_000n) return null;
  const kobo = percent ? percentDiscountKobo(amountKobo, Number(value)) : value;
  return kobo > amountKobo ? null : kobo;
}

/** POS-06: a discount on one line; nothing takes it off. Null when it is more than the line. */
export function setLineDiscount(cart: Cart, lineId: string, discountKobo: bigint): Cart | null {
  const line = cart.lines.find((each) => each.id === lineId);
  if (!line || discountKobo < 0n || discountKobo > grossOf(line)) return null;
  return changed(
    cart,
    cart.lines.map((each) => (each.id === lineId ? { ...each, discountKobo } : each)),
  );
}

/** POS-06: a discount on the whole sale. Null when it is more than the lines come to. */
export function setSaleDiscount(cart: Cart, discountKobo: bigint): Cart | null {
  const left = cart.lines.reduce(
    (sum, line) => sum + grossOf(line) - (line.discountKobo ?? 0n),
    0n,
  );
  if (discountKobo < 0n || discountKobo > left) return null;
  return { ...changed(cart), saleDiscountKobo: discountKobo };
}

/** POS-06: the manager's PIN was given for the discounts as they are now. */
export function approveDiscounts(cart: Cart, managerId: string): Cart {
  return { ...cart, approvedBy: managerId };
}

const lineInputs = (cart: Cart): TillLineInput[] =>
  cart.lines.map((line) => ({
    quantityMilli: line.quantityMilli,
    unitPriceKobo: line.unitPriceKobo,
    lineDiscountKobo: line.discountKobo ?? 0n,
    vatStatus: line.item.vatStatus,
  }));

/**
 * POS-06: whether the sale cannot be paid until a manager gives their PIN: a discount is above the
 * cashier's limit and nobody has approved it. A manager at the till approves their own.
 */
export function discountsNeedManager(cart: Cart, limitBp: number): boolean {
  if (cart.approvedBy) return false;
  return saleDiscountNeedsManager(lineInputs(cart), cart.saleDiscountKobo ?? 0n, limitBp);
}

/** POS-03, POS-06, POS-13, BR-MRT-06: every line's amount, discount and VAT, and the sale's total. */
export function cartTotals(cart: Cart, vatRateBp: number): TillTotals {
  return tillTotals(lineInputs(cart), cart.saleDiscountKobo ?? 0n, vatRateBp);
}

const asPayments = (cart: Cart): TillPayment[] =>
  cart.payments.map((payment) => ({
    method: payment.method,
    amountKobo: payment.amountKobo,
    tenderedKobo: payment.tenderedKobo,
  }));

/** POS-05: what is still to pay. */
export function dueKobo(cart: Cart, vatRateBp: number): bigint {
  const paid = cart.payments.reduce((sum, payment) => sum + payment.amountKobo, 0n);
  return cartTotals(cart, vatRateBp).totalKobo - paid;
}

/**
 * POS-05: takes a payment. Cash pays at most what is due, the rest being change; a card or transfer
 * never pays more than is due.
 */
export function addPayment(
  cart: Cart,
  vatRateBp: number,
  payment: {
    id: string;
    method: TillPaymentMethod;
    /** Cash: what was handed over. Card or transfer: what it paid. */
    givenKobo: bigint;
    reference: string | null;
  },
): Cart | { error: 'nothingDue' | 'tooMuch' | 'nothingGiven' } {
  const due = dueKobo(cart, vatRateBp);
  if (due <= 0n) return { error: 'nothingDue' };
  if (payment.givenKobo <= 0n) return { error: 'nothingGiven' };
  if (payment.method !== 'cash' && payment.givenKobo > due) return { error: 'tooMuch' };
  const amountKobo = payment.givenKobo < due ? payment.givenKobo : due;
  return {
    ...cart,
    payments: [
      ...cart.payments,
      {
        id: payment.id,
        method: payment.method,
        amountKobo,
        tenderedKobo: payment.method === 'cash' ? payment.givenKobo : null,
        reference: payment.method === 'cash' ? null : payment.reference,
      },
    ],
  };
}

export function removePayment(cart: Cart, paymentId: string): Cart {
  return { ...cart, payments: cart.payments.filter((payment) => payment.id !== paymentId) };
}

/** POS-05: the change to give: the cash payments' together. */
export function cartChangeKobo(cart: Cart): bigint {
  return asPayments(cart).reduce((sum, payment) => sum + (changeKobo(payment) ?? 0n), 0n);
}

/** POS-05: the sale completes only when its payments add up to its total exactly. */
export function cartSettled(cart: Cart, vatRateBp: number): boolean {
  return (
    cart.lines.length > 0 && paymentsSettle(cartTotals(cart, vatRateBp).totalKobo, asPayments(cart))
  );
}

/** What the till uploads for the sale's lines and payments: the contracts' JSON columns. */
export function saleColumns(cart: Cart): {
  lines: MartSaleLineUpload[];
  payments: MartSalePaymentUpload[];
} {
  return {
    lines: cart.lines.map((line) => ({
      id: line.id,
      product_id: line.item.productId,
      unit_id: line.item.unitId,
      quantity_milli: line.quantityMilli.toString(),
      unit_price_kobo: line.unitPriceKobo.toString(),
      price_source: 'retail',
      line_discount_kobo: (line.discountKobo ?? 0n).toString(),
      promotion_id: null,
      fuel_sale_id: null,
    })),
    payments: cart.payments.map((payment) => ({
      id: payment.id,
      method: payment.method,
      amount_kobo: payment.amountKobo.toString(),
      tendered_kobo: payment.tenderedKobo === null ? null : payment.tenderedKobo.toString(),
      reference: payment.reference,
    })),
  };
}

/** POS-10: a parked sale as kept on the device: JSON with its amounts as text. */
export function cartToJson(cart: Cart): string {
  return JSON.stringify(cart, (_key, value: unknown) =>
    typeof value === 'bigint' ? { $big: value.toString() } : value,
  );
}

export function cartFromJson(text: string): Cart {
  return JSON.parse(text, (_key, value: unknown) =>
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { $big?: unknown }).$big === 'string'
      ? BigInt((value as { $big: string }).$big)
      : value,
  ) as Cart;
}
