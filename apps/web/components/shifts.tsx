// SHF-10, BR-SHF-08: the words of a cash difference on Shift reports, and the limits on Shifts.
import { useState, type FormEvent } from 'react';
import { formatNaira, parseNaira } from '@dip-ledger/domain';
import { Card } from './ui';

/** NFR-16: the status colour that goes with the words of `varianceText`. */
export function varianceTone(varianceKobo: string): 'short' | 'over' | 'balanced' {
  const variance = BigInt(varianceKobo);
  return variance === 0n ? 'balanced' : variance < 0n ? 'short' : 'over';
}

/** BR-SHF-07 in words: below zero is a shortage. */
export function varianceText(varianceKobo: string): string {
  const variance = BigInt(varianceKobo);
  if (variance === 0n) return 'No difference';
  return variance < 0n
    ? `Short by ₦${formatNaira(-variance)}`
    : `Over by ₦${formatNaira(variance)}`;
}

export interface VarianceLimits {
  varianceTier1Kobo: string;
  varianceTier2Kobo: string;
}

/** The two limits as typed, in kobo; throws a message for the person when they are not right. */
export function limitsOf(first: string, second: string): VarianceLimits {
  const [tier1, tier2] = [parseNaira(first), parseNaira(second)];
  if (tier1 === null || tier2 === null || tier1 < 0n || tier2 < 0n)
    throw new Error('Type both limits in naira, with at most 2 decimal places.');
  if (tier1 > tier2) throw new Error('The owner limit can’t be below the manager limit.');
  return { varianceTier1Kobo: tier1.toString(), varianceTier2Kobo: tier2.toString() };
}

/** BR-SHF-08: which differences close by themselves, and which need an owner. */
export function LimitsForm({
  limits,
  onSave,
}: {
  limits: VarianceLimits;
  onSave: (first: string, second: string) => void;
}) {
  const [first, setFirst] = useState(formatNaira(BigInt(limits.varianceTier1Kobo)));
  const [second, setSecond] = useState(formatNaira(BigInt(limits.varianceTier2Kobo)));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave(first, second);
  };
  return (
    <Card
      className="limits-card"
      title="Limits"
      sub="Shifts that are already closed keep the limits they were closed with."
    >
      <form onSubmit={submit} className="limits">
        <label>
          A shift closes by itself up to (₦)
          <input
            className="field num"
            required
            inputMode="decimal"
            value={first}
            onChange={(event) => setFirst(event.target.value)}
          />
        </label>
        <label>
          A station manager approves up to (₦)
          <input
            className="field num"
            required
            inputMode="decimal"
            value={second}
            onChange={(event) => setSecond(event.target.value)}
          />
        </label>
        <button type="submit" className="btn">
          Save limits
        </button>
      </form>
    </Card>
  );
}
