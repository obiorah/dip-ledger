// RPT-05, WET-11 (CTO, 1 Jan 2027): a margin report links here to what has no cost yet. In the address as `cost=missing`.

export const COST_MISSING = 'missing';

/** All of a list, or only what has no cost. For who may see costs. */
export function CostFilter({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (value: string) => void;
}) {
  return (
    <label className="filter-field">
      <span>Cost</span>
      <select
        className="field"
        value={value === COST_MISSING ? COST_MISSING : ''}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All</option>
        <option value={COST_MISSING}>Cost missing</option>
      </select>
    </label>
  );
}
