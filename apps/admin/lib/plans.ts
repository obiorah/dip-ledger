import {
  FEATURE_KEYS,
  formatNaira,
  LIMIT_KEYS,
  LIMIT_NAMES,
  parseNaira,
  type LimitKey,
} from '@dip-ledger/domain';
import type { AddonTermsInput, PlanTermsInput, PlatformPlan } from '@dip-ledger/contracts';

type Terms = Pick<PlatformPlan['versions'][number], 'pricePerStationKobo' | 'features' | 'limits'>;

/** A limit as it is typed: a number, naira for the AI cap, or "unlimited". */
export const limitText = (key: LimitKey, value: string | null = '0'): string =>
  value === null
    ? 'unlimited'
    : value === 'platform'
      ? value
      : key === 'ai_monthly_cap_kobo'
        ? formatNaira(BigInt(value))
        : value;

function limitOf(key: LimitKey, text: string): string | null {
  if (text.toLowerCase() === 'unlimited') return null;
  const value =
    key === 'ai_monthly_cap_kobo'
      ? parseNaira(text)
      : /^\d{1,15}$/.test(text)
        ? BigInt(text)
        : null;
  if (value === null)
    throw new Error(`${LIMIT_NAMES[key]}: enter a number, or the word unlimited.`);
  return String(value);
}

/** The terms in the form, every limit said. */
export function termsFrom(fields: Record<string, string>): PlanTermsInput {
  const price = parseNaira(fields.price ?? '');
  if (price === null) throw new Error('Enter the price in naira, like 40,000.');
  return {
    pricePerStationKobo: String(price),
    features: FEATURE_KEYS.filter((key) => fields[`feature:${key}`] === 'on'),
    limits: Object.fromEntries(
      LIMIT_KEYS.map((key) => [key, limitOf(key, fields[`limit:${key}`] ?? '')]),
    ),
  };
}

/** An add-on's terms: the price, and for each ticked plan what it gives there. What is left empty gives nothing. */
export function addonTermsFrom(
  fields: Record<string, string>,
  plans: readonly { id: string }[],
): AddonTermsInput {
  const price = parseNaira(fields.price ?? '');
  if (price === null) throw new Error('Enter the price in naira, like 25,000.');
  const on = plans.filter(({ id }) => fields[`on:${id}`] === 'on');
  if (on.length === 0) throw new Error('Choose at least one plan it goes on.');
  return {
    pricePerStationKobo: String(price),
    plans: on.map(({ id }) => ({
      planId: id,
      features: FEATURE_KEYS.filter((key) => fields[`${id}:feature:${key}`] === 'on'),
      limits: Object.fromEntries(
        LIMIT_KEYS.flatMap((key) => {
          const text = (fields[`${id}:limit:${key}`] ?? '').trim();
          if (text === '') return [];
          if (key === 'ai_monthly_cap_kobo' && text.toLowerCase() === 'platform')
            return [[key, 'platform']];
          return [[key, limitOf(key, text)]];
        }),
      ),
    })),
  };
}

/** What a new plan's form starts with: nothing included, so that each thing is a choice. */
export const NO_TERMS: Terms = {
  pricePerStationKobo: '0',
  features: {},
  limits: Object.fromEntries(LIMIT_KEYS.map((key) => [key, '0'])),
} as Terms;
