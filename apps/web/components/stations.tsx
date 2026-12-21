// SET-01, SET-03 to SET-06: the presentational parts of station setup.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { lowLevelText, quantity, type Pump, type StationDetails, type Tank } from '../lib/setup';
import { formatLagos } from '../lib/time';

export function StationTable({ stations }: { stations: StationDetails[] }) {
  if (stations.length === 0) return <p>No stations yet.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Code</th>
          <th>Station</th>
          <th>Address</th>
          <th>LGA, state</th>
          <th>NMDPRA licence</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        {stations.map((station) => (
          <tr key={station.id}>
            <td>{station.code}</td>
            <td>
              <Link href={`/stations/${station.id}`}>{station.name}</Link>
            </td>
            <td>{station.address ?? 'Not filled in'}</td>
            <td>{[station.lga, station.state].filter(Boolean).join(', ')}</td>
            <td>{station.nmdpraLicenceNo ?? ''}</td>
            <td>{station.archived ? 'Archived' : 'Active'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function TankTable({
  tanks,
  selectedId,
  onSelect,
}: {
  tanks: Tank[];
  selectedId: string | null;
  onSelect: ((id: string) => void) | null;
}) {
  if (tanks.length === 0) return <p>No tanks yet.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Tank</th>
          <th>Product</th>
          <th className="num">Capacity</th>
          <th>Low-level alert</th>
          <th className="num">Dead stock</th>
          <th>Dip chart</th>
          <th>Status</th>
          {onSelect ? <th /> : null}
        </tr>
      </thead>
      <tbody>
        {tanks.map((tank) => (
          <tr key={tank.id} className={tank.id === selectedId ? 'selected' : undefined}>
            <td>{tank.name}</td>
            <td>{tank.productName}</td>
            <td className="num">{quantity(tank.capacityMilli, tank.unit)}</td>
            <td>{lowLevelText(tank)}</td>
            <td className="num">{quantity(tank.deadStockMilli, tank.unit)}</td>
            <td>
              {tank.calibration.length > 0 ? `${tank.calibration.length} rows` : 'No chart yet'}
            </td>
            <td>{tank.archived ? 'Archived' : 'Active'}</td>
            {onSelect ? (
              <td>
                <button type="button" className="link" onClick={() => onSelect(tank.id)}>
                  Change
                </button>
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One row per nozzle, the pump's own cells on its first. `actions` is what the person may do. */
export function PumpTable({
  pumps,
  tanks,
  selectedId,
  actions,
}: {
  pumps: Pump[];
  tanks: Tank[];
  selectedId: string | null;
  actions?: (pump: Pump) => ReactNode;
}) {
  if (pumps.length === 0) return <p>No pumps yet.</p>;
  const tank = (id: string) => tanks.find((one) => one.id === id);
  return (
    <table>
      <thead>
        <tr>
          <th>Pump</th>
          <th>Status</th>
          <th>Nozzle</th>
          <th>Draws from</th>
          <th className="num">Starting meter</th>
          <th className="num">Meter now</th>
          {actions ? <th /> : null}
        </tr>
      </thead>
      {pumps.map((pump) => {
        const rows = pump.nozzles.length || 1;
        return (
          <tbody key={pump.id}>
            {(pump.nozzles.length > 0 ? pump.nozzles : [null]).map((nozzle, i) => (
              <tr
                key={nozzle?.id ?? pump.id}
                className={pump.id === selectedId ? 'selected' : undefined}
              >
                {i === 0 ? (
                  <>
                    <td rowSpan={rows}>{pump.name}</td>
                    <td rowSpan={rows} className={pump.outOfServiceAt ? 'error' : undefined}>
                      {pumpStatus(pump)}
                    </td>
                  </>
                ) : null}
                {nozzle ? (
                  <>
                    <td>
                      {nozzle.name}
                      {nozzle.archived ? ' (archived)' : ''}
                    </td>
                    <td>
                      {tank(nozzle.tankId)?.name ?? '?'}{' '}
                      <span className="muted">{tank(nozzle.tankId)?.productName}</span>
                    </td>
                    <td className="num">{nozzle.startingMeter}</td>
                    <td className="num">{nozzle.meterReading}</td>
                  </>
                ) : (
                  <td colSpan={4}>No nozzles</td>
                )}
                {actions && i === 0 ? <td rowSpan={rows}>{actions(pump)}</td> : null}
              </tr>
            ))}
          </tbody>
        );
      })}
    </table>
  );
}

export function pumpStatus(pump: Pump): string {
  if (pump.archived) return 'Archived';
  if (!pump.outOfServiceAt) return 'Working';
  return `Out of service since ${formatLagos(pump.outOfServiceAt)}: ${pump.outOfServiceReason ?? ''}`;
}
