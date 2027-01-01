import { formatQuantity } from './money.js';

/**
 * INV-03, INV-10 (CTO, 1 Jan 2027): a shop unit's name with a quantity, "1 piece", "3 pieces". The one helper
 * web, phone, alerts and the order PDF use. A unit is free text the business types; only these common
 * words are made plural. Any other name, or one already plural, stays exactly as typed.
 */
const PLURALS: Readonly<Record<string, string>> = {
  bag: 'bags',
  bar: 'bars',
  bottle: 'bottles',
  box: 'boxes',
  bucket: 'buckets',
  bundle: 'bundles',
  bunch: 'bunches',
  can: 'cans',
  carton: 'cartons',
  case: 'cases',
  crate: 'crates',
  cup: 'cups',
  dozen: 'dozens',
  drum: 'drums',
  gallon: 'gallons',
  gram: 'grams',
  jar: 'jars',
  jerrycan: 'jerrycans',
  keg: 'kegs',
  kilogram: 'kilograms',
  litre: 'litres',
  liter: 'liters',
  loaf: 'loaves',
  pack: 'packs',
  packet: 'packets',
  pair: 'pairs',
  piece: 'pieces',
  plate: 'plates',
  roll: 'rolls',
  sachet: 'sachets',
  sack: 'sacks',
  set: 'sets',
  tin: 'tins',
  tray: 'trays',
  tube: 'tubes',
  unit: 'units',
};

/** Keeps the case the business typed: "Carton" gives "Cartons", "CARTON" gives "CARTONS". */
function likeTyped(typed: string, plural: string): string {
  if (typed === typed.toUpperCase() && typed !== typed.toLowerCase()) return plural.toUpperCase();
  if (typed[0] !== undefined && typed[0] === typed[0].toUpperCase())
    return plural[0]!.toUpperCase() + plural.slice(1);
  return plural;
}

/** The name for many of the unit, or the name as typed when it is not a common word. */
export function pluralUnitName(unitName: string): string {
  const typed = unitName.trim();
  const plural = PLURALS[typed.toLowerCase()];
  return plural === undefined ? unitName : likeTyped(typed, plural);
}

/** The unit's name for this quantity (thousandths): singular for exactly one, plural otherwise. */
export function unitNameFor(quantityMilli: bigint, unitName: string): string {
  const size = quantityMilli < 0n ? -quantityMilli : quantityMilli;
  return size === 1_000n ? unitName : pluralUnitName(unitName);
}

/** "3 pieces", "1 piece", "1.5 cartons". */
export function quantityWithUnit(quantityMilli: bigint, unitName: string): string {
  return `${formatQuantity(quantityMilli)} ${unitNameFor(quantityMilli, unitName)}`;
}
