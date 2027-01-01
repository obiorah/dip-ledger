import { formatQuantity } from '@dip-ledger/domain';

/**
 * README section 7, Sales by day: one axis from zero with three or four round steps that holds the largest day. Whole numbers
 * only (kobo or ml), by integers. Example: a largest day of ₦4,350,000 gives steps of ₦2,000,000 up to ₦6,000,000.
 */
export function axisSteps(largest: bigint, one: bigint): bigint[] {
  for (let power = one; ; power *= 10n) {
    for (const size of [1n, 2n, 5n]) {
      const step = size * power;
      if (step * 4n >= largest) {
        const steps = largest > step * 3n ? 4 : 3;
        return Array.from({ length: steps + 1 }, (_, index) => step * BigInt(index));
      }
    }
  }
}

/** A round step in few characters: "₦500k", "₦1.5m", "20,000". Only for an axis; a figure is never shortened. */
export function axisText(value: bigint, unit: 'naira' | 'litre'): string {
  if (unit === 'litre') return formatQuantity(value);
  const naira = value / 100n;
  const [by, letter] =
    naira >= 1_000_000_000n
      ? [1_000_000_000n, 'bn']
      : naira >= 1_000_000n
        ? [1_000_000n, 'm']
        : naira >= 1000n
          ? [1000n, 'k']
          : [1n, ''];
  const tenths = ((naira % by) * 10n) / by;
  return `₦${naira / by}${tenths > 0n ? `.${tenths}` : ''}${letter}`;
}
