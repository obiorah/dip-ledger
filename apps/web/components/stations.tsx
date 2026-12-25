// SET-01, SET-03 to SET-06: the presentational parts of station setup.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { lowLevelText, quantity, type Pump, type StationDetails, type Tank } from '../lib/setup';
import { formatLagos } from '../lib/time';
import { Chip, DataTable, type Column } from './ui';

/** Active is the usual state, so it is plain words; Archived is a chip. */
function Status({ archived }: { archived: boolean }) {
  return archived ? <Chip tone="plain">Archived</Chip> : <>Active</>;
}

const stationColumns: Column<StationDetails>[] = [
  {
    label: 'Station',
    title: true,
    cell: (station) => <Link href={`/stations/${station.id}`}>{station.name}</Link>,
  },
  { label: 'Code', cell: (station) => station.code },
  { label: 'Address', cell: (station) => station.address ?? 'Not filled in' },
  {
    label: 'LGA, state',
    cell: (station) => [station.lga, station.state].filter(Boolean).join(', '),
  },
  { label: 'NMDPRA licence', cell: (station) => station.nmdpraLicenceNo ?? '' },
  { label: 'Status', cell: (station) => <Status archived={station.archived} /> },
];

export function StationTable({ stations }: { stations: StationDetails[] }) {
  return (
    <DataTable
      columns={stationColumns}
      rows={stations}
      rowKey={(station) => station.id}
      caption="Stations"
      empty="No stations yet. Each station you add appears here."
    />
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
  const columns: Column<Tank>[] = [
    { label: 'Tank', title: true, cell: (tank) => tank.name },
    { label: 'Product', cell: (tank) => tank.productName },
    { label: 'Capacity', figure: true, cell: (tank) => quantity(tank.capacityMilli, tank.unit) },
    { label: 'Low-level alert', cell: (tank) => lowLevelText(tank) },
    { label: 'Dead stock', figure: true, cell: (tank) => quantity(tank.deadStockMilli, tank.unit) },
    {
      label: 'Dip chart',
      cell: (tank) =>
        tank.calibration.length > 0 ? `${tank.calibration.length} rows` : 'No chart yet',
    },
    { label: 'Status', cell: (tank) => <Status archived={tank.archived} /> },
  ];
  if (onSelect)
    columns.push({
      label: 'Change a tank',
      action: true,
      cell: (tank) => (
        <button
          type="button"
          className="btn alt"
          aria-label={`Change ${tank.name}`}
          aria-expanded={tank.id === selectedId}
          onClick={() => onSelect(tank.id)}
        >
          Change
        </button>
      ),
    });
  return (
    <DataTable
      columns={columns}
      rows={tanks}
      rowKey={(tank) => tank.id}
      caption="Tanks"
      selected={(tank) => tank.id === selectedId}
      empty="No tanks yet. Each tank you add appears here."
    />
  );
}

/** One row per pump, each nozzle a line in the nozzle columns. `actions` is what the person may do. */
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
  const tank = (id: string) => tanks.find((one) => one.id === id);
  const lines = (pump: Pump, line: (nozzle: Pump['nozzles'][number]) => ReactNode) =>
    pump.nozzles.length === 0 ? (
      <span className="muted">No nozzles</span>
    ) : (
      <span className="cell-lines">
        {pump.nozzles.map((nozzle) => (
          <span key={nozzle.id}>{line(nozzle)}</span>
        ))}
      </span>
    );
  const columns: Column<Pump>[] = [
    { label: 'Pump', title: true, cell: (pump) => pump.name },
    {
      label: 'Status',
      cell: (pump) =>
        pump.outOfServiceAt && !pump.archived ? (
          <span className="error-text">{pumpStatus(pump)}</span>
        ) : pump.archived ? (
          <Chip tone="plain">Archived</Chip>
        ) : (
          pumpStatus(pump)
        ),
    },
    {
      label: 'Nozzle',
      cell: (pump) =>
        lines(pump, (nozzle) => (
          <>
            {nozzle.name}
            {nozzle.archived ? <span className="muted"> (archived)</span> : null}
          </>
        )),
    },
    {
      label: 'Draws from',
      cell: (pump) =>
        lines(pump, (nozzle) => (
          <>
            {tank(nozzle.tankId)?.name ?? '?'}{' '}
            <span className="muted">{tank(nozzle.tankId)?.productName}</span>
          </>
        )),
    },
    {
      label: 'Starting meter',
      figure: true,
      cell: (pump) => lines(pump, (nozzle) => nozzle.startingMeter),
    },
    {
      label: 'Meter now',
      figure: true,
      cell: (pump) => lines(pump, (nozzle) => nozzle.meterReading),
    },
  ];
  if (actions) columns.push({ label: 'Change a pump', action: true, cell: actions });
  return (
    <DataTable
      columns={columns}
      rows={pumps}
      rowKey={(pump) => pump.id}
      caption="Pumps and nozzles"
      selected={(pump) => pump.id === selectedId}
      empty="No pumps yet. Each pump you add appears here, with its nozzles."
    />
  );
}

export function pumpStatus(pump: Pump): string {
  if (pump.archived) return 'Archived';
  if (!pump.outOfServiceAt) return 'Working';
  return `Out of service since ${formatLagos(pump.outOfServiceAt)}: ${pump.outOfServiceReason ?? ''}`;
}
