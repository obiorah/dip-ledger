// BR-NUM-01 to 03: money, quantities and meter readings as integers. No function here uses a floating-point
// number: text goes straight to bigint and back.

/** Thousandths in one unit: millilitres in a litre, grams in a kg, litres in a scm (BR-NUM-01). */
const THOUSANDTHS = 1000n;

const MONEY_DECIMALS = 2;
const QUANTITY_DECIMALS = 3;
/** BR-NUM-03: station totaliser meters read to 2 decimal places of a litre. */
const METER_DECIMALS = 2;

/**
 * `numerator / denominator`, a half rounded up. A negative result rounds as its positive twin does, so
 * a reversing entry cancels the original exactly.
 */
export function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  const size = numerator < 0n ? -numerator : numerator;
  const rounded = (2n * size + denominator) / (2n * denominator);
  return numerator < 0n ? -rounded : rounded;
}

/**
 * BR-NUM-02: one line's amount in kobo, quantity × unit price, rounded half-up once. The quantity is in
 * millilitres or thousandths (`_ml`, `_milli`) and the price is per whole litre, kg, scm or item. Call
 * it once per line with the line's whole quantity; never add up rounded parts of a line.
 */
export function lineAmountKobo(quantity: bigint, unitPriceKobo: bigint): bigint {
  return divideHalfUp(quantity * unitPriceKobo, THOUSANDTHS);
}

/**
 * SHF-03: the quantity an amount of money buys, in thousandths, rounded half-up once. The amount stays as
 * the customer paid it; only the quantity is worked out.
 */
export function quantityForAmount(amountKobo: bigint, unitPriceKobo: bigint): bigint {
  if (unitPriceKobo <= 0n) throw new RangeError('A price must be above zero');
  return divideHalfUp(amountKobo * THOUSANDTHS, unitPriceKobo);
}

/**
 * Typed text as an integer count of its smallest place, or null when it is not a plain number with at
 * most `decimals` places. Extra places are refused, not rounded: the person typed something we cannot store.
 */
function parseDecimal(text: string, decimals: number): bigint | null {
  const match = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) return null;
  return BigInt(match[1]!.replaceAll(',', '') + fraction.padEnd(decimals, '0'));
}

function formatDecimal(value: bigint, decimals: number, shown: number): string {
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, -decimals).replace(/\B(?=(\d{3})+$)/g, ',');
  const fraction = digits.slice(-decimals);
  // Never hides a digit that is not zero.
  const trimmed = fraction.slice(0, shown) + fraction.slice(shown).replace(/0+$/, '');
  return `${value < 0n ? '-' : ''}${whole}${trimmed ? `.${trimmed}` : ''}`;
}

/** Naira as typed ("1,250.50") in kobo. Null when it is not an amount of naira and kobo. */
export function parseNaira(text: string): bigint | null {
  return parseDecimal(text, MONEY_DECIMALS);
}

/** Kobo as naira with both kobo digits and thousands separators: "1,250.50". No currency sign. */
export function formatNaira(kobo: bigint): string {
  return formatDecimal(kobo, MONEY_DECIMALS, MONEY_DECIMALS);
}

/** Litres, kg, scm or items as typed ("33.5") in thousandths. Null when finer than a thousandth. */
export function parseQuantity(text: string): bigint | null {
  return parseDecimal(text, QUANTITY_DECIMALS);
}

/** Thousandths as a quantity, without trailing zeros: "33.5". */
export function formatQuantity(thousandths: bigint): string {
  return formatDecimal(thousandths, QUANTITY_DECIMALS, 0);
}

/**
 * BR-NUM-03: a meter reading in litres, as entered, in millilitres for arithmetic. Null when it is not a
 * reading with at most 2 decimal places. Takes a `numeric(14,2)` column's text as it is.
 */
export function meterReadingToMl(reading: string): bigint | null {
  const hundredths = parseDecimal(reading, METER_DECIMALS);
  return hundredths === null ? null : hundredths * 10n;
}

/**
 * Web redesign (README section 11): a quantity with at least one decimal, "1,480.0", never hiding a digit
 * that is not zero ("19.55"). Thousandths of the unit, as stored.
 */
export function formatVolume(thousandths: bigint): string {
  return formatDecimal(thousandths, QUANTITY_DECIMALS, 1);
}

/** A meter reading as read ("184220.00") with at least one decimal: "184,220.0"; "1040.55" stays. */
export function formatMeter(reading: string): string {
  const ml = meterReadingToMl(reading);
  return ml === null ? reading : formatVolume(ml);
}
