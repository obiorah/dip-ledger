'use client';

/** The station and the days a page shows, kept in its address by the page. */
export function PeriodFilters({
  stations,
  stationId,
  from,
  to,
  onChange,
}: {
  stations: readonly { id: string; name: string }[];
  stationId: string;
  from: string;
  to: string;
  onChange: (key: 'station' | 'from' | 'to', value: string) => void;
}) {
  return (
    <div className="actions">
      {stations.length > 1 ? (
        <label className="filter-field">
          <span>Station</span>
          <select
            className="field"
            value={stationId}
            onChange={(event) => onChange('station', event.target.value)}
          >
            <option value="">All stations</option>
            {stations.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="filter-field">
        <span>From</span>
        <input
          className="field"
          type="date"
          value={from}
          onChange={(event) => onChange('from', event.target.value)}
        />
      </label>
      <label className="filter-field">
        <span>To</span>
        <input
          className="field"
          type="date"
          value={to}
          onChange={(event) => onChange('to', event.target.value)}
        />
      </label>
    </div>
  );
}
