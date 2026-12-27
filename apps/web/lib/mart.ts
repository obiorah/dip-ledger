// POS-02, POS-06, POS-11: the Mart page's sums and words, kept apart from the page so they can be tested.
import { formatNaira, parseNaira } from '@dip-ledger/domain';
import {
  QUICK_KEY_PAGES,
  QUICK_KEYS_PER_PAGE,
  type QuickKeyInput,
  type QuickKeySet,
  type TillSettings,
  type TillSummary,
} from '@dip-ledger/contracts';

export { QUICK_KEY_PAGES, QUICK_KEYS_PER_PAGE };

/** A key's place: "1:7" is page 1, position 7. */
export const placeOf = (page: number, position: number) => `${page}:${position}`;

/** A key as the page holds it while it is being arranged. */
export interface DraftKey {
  productId: string;
  unitId: string | null;
}

export function draftOf(set: QuickKeySet): Map<string, DraftKey> {
  return new Map(
    set.keys.map((key) => [
      placeOf(key.page, key.position),
      { productId: key.productId, unitId: key.unitId },
    ]),
  );
}

/** The keys to save, in page and position order. */
export function keysOf(draft: ReadonlyMap<string, DraftKey>): QuickKeyInput[] {
  return [...draft.entries()]
    .map(([place, key]) => {
      const [page, position] = place.split(':').map(Number) as [number, number];
      return { page, position, productId: key.productId, unitId: key.unitId };
    })
    .sort((a, b) => a.page - b.page || a.position - b.position);
}

/** What a key reads: "Table water 50cl", "Bread · Crate of 12". */
export function keyLabel(set: QuickKeySet, key: DraftKey): { name: string; unit: string } {
  const item = set.items.find((each) => each.id === key.productId);
  if (!item) {
    // An item archived since the keys were saved: the saved name stays until the key is changed.
    const saved = set.keys.find(
      (each) => each.productId === key.productId && each.unitId === key.unitId,
    );
    return { name: saved?.name ?? 'Item no longer sold', unit: saved?.unitName ?? '' };
  }
  const pack = key.unitId ? item.packs.find((each) => each.id === key.unitId) : undefined;
  return { name: item.name, unit: pack ? pack.name : item.unit };
}

/** POS-06: basis points as a percent the owner types: 1250 is "12.5". */
export function percentText(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const rest = bp % 100;
  if (rest === 0) return String(whole);
  return `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}

/** "12.5" as 1250 basis points; null when it is not a percent from 0 to 100 with at most 2 decimals. */
export function percentToBp(text: string): number | null {
  const match = /^\s*(\d{1,3})(?:\.(\d{1,2}))?\s*%?\s*$/.exec(text);
  if (!match) return null;
  const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return bp > 10_000 ? null : bp;
}

/** The till limits as typed. Throws a message for the person when one is not right. */
export function tillSettingsOf(form: {
  float: string;
  discount: string;
  returns: string;
  tier1: string;
  tier2: string;
}): TillSettings {
  const naira = (text: string, what: string) => {
    const kobo = parseNaira(text);
    if (kobo === null || kobo < 0n)
      throw new Error(`Type the ${what} in naira, with at most 2 decimal places.`);
    return kobo;
  };
  const bp = percentToBp(form.discount);
  if (bp === null)
    throw new Error('Type the discount limit as a percent from 0 to 100, like 5 or 12.5.');
  const tier1 = naira(form.tier1, 'automatic limit');
  const tier2 = naira(form.tier2, 'manager limit');
  if (tier1 > tier2) throw new Error('The owner limit can’t be below the manager limit.');
  return {
    tillOpeningFloatKobo: naira(form.float, 'opening float').toString(),
    cashierDiscountLimitBp: bp,
    cashierReturnLimitKobo: naira(form.returns, 'return limit').toString(),
    tillVarianceTier1Kobo: tier1.toString(),
    tillVarianceTier2Kobo: tier2.toString(),
  };
}

export const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;

/** POS-11: a till's state in words, and who decides next. */
export function tillStatus(till: Pick<TillSummary, 'status' | 'count'>): {
  tone: 'open' | 'wait' | 'back' | 'closed';
  label: string;
} {
  if (till.status === 'open') return { tone: 'open', label: 'Open' };
  if (till.status === 'pending_approval')
    // A recount keeps the till waiting until the cashier counts again on the station app.
    return till.count?.decision?.decision === 'recount'
      ? { tone: 'back', label: 'Sent back for recount' }
      : till.count?.band === 'owner'
        ? { tone: 'wait', label: 'Waiting for an owner' }
        : { tone: 'wait', label: 'Waiting for a manager' };
  return { tone: 'closed', label: 'Closed' };
}

/** BR-SHF-08 with the till's own limits: which differences close by themselves, and which need an owner. */
export function tillLimitsText(settings: TillSettings): string {
  return (
    `A till closes by itself up to ${naira(settings.tillVarianceTier1Kobo)} of difference; ` +
    `a station manager approves up to ${naira(settings.tillVarianceTier2Kobo)}; above that, an owner.`
  );
}
