import {
  changeKobo,
  isSellableQuantity,
  paymentsSettle,
  quantityStepMilli,
  tillTotals,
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
    ...cart,
    payments: [],
    lines: [...cart.lines, { id: newId(), item, quantityMilli: ONE, unitPriceKobo: priceKobo }],
  };
}

/** POS-03: a new quantity; nothing, or less, takes the line off. A change clears the payments. */
export function setQuantity(cart: Cart, lineId: string, quantityMilli: bigint): Cart {
  const line = cart.lines.find((each) => each.id === lineId);
  if (!line) return cart;
  if (quantityMilli <= 0n) return removeLine(cart, lineId);
  if (!isSellableQuantity(quantityMilli, stepOf(line.item))) return cart;
  return {
    payments: [],
    lines: cart.lines.map((each) => (each.id === lineId ? { ...each, quantityMilli } : each)),
  };
}

export function removeLine(cart: Cart, lineId: string): Cart {
  return { payments: [], lines: cart.lines.filter((line) => line.id !== lineId) };
}

/** POS-03, POS-13, BR-MRT-06: every line's amount and VAT, and the sale's total. */
export function cartTotals(cart: Cart, vatRateBp: number): TillTotals {
  return tillTotals(
    cart.lines.map((line) => ({
      quantityMilli: line.quantityMilli,
      unitPriceKobo: line.unitPriceKobo,
      lineDiscountKobo: 0n,
      vatStatus: line.item.vatStatus,
    })),
    0n,
    vatRateBp,
  );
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
      line_discount_kobo: '0',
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
