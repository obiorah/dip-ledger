// RPT-01, RPT-14 (web redesign README section 7 item 3, screens/02-owner-home.png): Stations today, and the
// station picker that narrows Home to one station. Pure, so the tests render them.
import Link from 'next/link';
import type { Overview, OverviewStation, OverviewTotals } from '@dip-ledger/contracts';
import { alertsText, formatQuantity, formatVolume, litresSplit } from '@dip-ledger/domain';
import { whenText } from './needs';
import { Amount, CardDay, ExpensesDay, NotRecorded, WetStockDay } from './dashboard';
import { Card, Chip, DataTable, Difference, differenceOf, Mark, type Column } from './ui';
import { usePlanAccess } from './plan-access';

/**
 * RPT-14: Home for one station. The figures, How customers paid and Today's shifts are that station's; a station
 * the person may not see (or none) leaves the overview as it is.
 */
export function narrowOverview(overview: Overview, stationId: string | null): Overview {
  const station = stationId ? overview.stations.find((each) => each.stationId === stationId) : null;
  if (!station) return overview;
  return {
    tradingDay: overview.tradingDay,
    today: overview.today,
    stations: [station],
    totals: station.totals,
    figures: station.figures,
    shifts: overview.shifts.filter((shift) => shift.stationId === station.stationId),
  };
}

/** The station picked in the address, when it is one of the person's stations; otherwise all of them. */
export function pickedStation(
  param: string | null,
  stations: readonly { id: string }[],
): string | null {
  return param && stations.some((station) => station.id === param) ? param : null;
}

function fuelsOf(totals: OverviewTotals) {
  return litresSplit(
    totals.fuels.map((fuel) => ({
      name: fuel.name,
      presetKey: fuel.presetKey,
      unit: fuel.unit,
      soldMilli: BigInt(fuel.soldMilli),
    })),
  );
}

/** Largest shortage first; a station with nothing counted after every counted one. */
export function stationsTodayRows(overview: Overview): OverviewStation[] {
  const key = (station: OverviewStation) => {
    const cash = station.figures.cashDifferenceKobo;
    return cash === null ? null : BigInt(cash);
  };
  return [...overview.stations].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    if (x === null || y === null) {
      if (x !== y) return x === null ? 1 : -1;
      return a.name.localeCompare(b.name);
    }
    return x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name);
  });
}

/** The fuels Stations today has a column for: PMS and AGO always, other fuels when one sold something. */
function fuelColumns(overview: Overview): Column<OverviewStation>[] {
  const splits = overview.stations.map((station) => fuelsOf(station.totals));
  const otherLitres = splits.some((split) => split.otherFuels.length > 0);
  // RPT-01: a fuel sold by the kg (LPG) is never added to litres: it has a column of its own.
  const units = new Map<string, string>();
  for (const split of splits) for (const fuel of split.otherUnits) units.set(fuel.name, fuel.unit);
  const columns: Column<OverviewStation>[] = [
    {
      label: 'PMS',
      figure: true,
      cell: (row) => `${formatVolume(fuelsOf(row.totals).pmsMilli)} L`,
    },
    {
      label: 'AGO',
      figure: true,
      cell: (row) => `${formatVolume(fuelsOf(row.totals).agoMilli)} L`,
    },
    ...(otherLitres
      ? [
          {
            label: 'Other fuels',
            figure: true,
            cell: (row: OverviewStation) =>
              `${formatVolume(fuelsOf(row.totals).otherFuels.reduce((sum, fuel) => sum + fuel.soldMilli, 0n))} L`,
          },
        ]
      : []),
    ...[...units].map(([name, unit]) => ({
      label: name,
      figure: true,
      cell: (row: OverviewStation) =>
        `${formatQuantity(fuelsOf(row.totals).otherUnits.find((fuel) => fuel.name === name)?.soldMilli ?? 0n)} ${unit}`,
    })),
  ];
  // RPT-13: a station without a shift sold an unknown number of litres, not none.
  return columns.map((column) => ({
    ...column,
    cell: (row) => (row.figures.fuelRecorded ? column.cell(row) : <NotRecorded />),
  }));
}

/**
 * RPT-01: one row a station, largest shortage first, and a total row that is the company's figures. A station's
 * name opens Shifts filtered to it, or its Shift reports for today for someone without Shifts.
 */
export function StationsToday({
  overview,
  hrefOf,
  now,
}: {
  overview: Overview;
  hrefOf: (stationId: string) => string;
  now: Date;
}) {
  const fuels = fuelColumns(overview);
  // BIL-08: without the mart in the plan there is no shop to sell.
  const shop = usePlanAccess(['mart.pos']) !== 'none';
  const columns: Column<OverviewStation>[] = [
    {
      label: 'Station',
      title: true,
      cell: (row) => (
        <Link className="name-button" href={hrefOf(row.stationId)}>
          {row.name}
        </Link>
      ),
    },
    ...fuels,
    {
      label: 'Fuel sales',
      figure: true,
      cell: (row) => <Amount kobo={row.figures.fuelRecorded ? row.totals.salesKobo : null} />,
    },
    ...(shop
      ? [
          {
            label: 'Shop sales',
            figure: true,
            cell: (row: OverviewStation) => <Amount kobo={row.figures.shopKobo} />,
          },
        ]
      : []),
    {
      label: 'Cash difference',
      cell: (row) => <Difference varianceKobo={row.figures.cashDifferenceKobo} />,
    },
    {
      label: 'Card difference',
      cell: (row) => <CardDay kobo={row.figures.cardDifferenceKobo} />,
    },
    {
      label: 'Stock loss or gain',
      figure: true,
      cell: (row) => <WetStockDay wetStock={row.figures.wetStock} />,
    },
    {
      label: 'Expenses',
      figure: true,
      cell: (row) => <ExpensesDay expenses={row.figures.expenses} />,
    },
    { label: 'Open alerts', cell: (row) => alertsText(row.figures.alerts) },
    {
      label: 'Last sync',
      cell: (row) => (
        <>
          {row.lastSyncedAt ? whenText(row.lastSyncedAt, now) : 'Never'}
          {row.lateSync ? (
            <>
              {' '}
              <Chip tone="stale">
                <Mark>●</Mark>Late
              </Chip>
            </>
          ) : null}
        </>
      ),
    },
  ];
  const split = fuelsOf(overview.totals);
  const recorded = overview.figures.fuelRecorded;
  const title = overview.today ? 'Stations today' : 'Stations';
  const totalFuel = (label: string): string => {
    if (!recorded) return 'Not recorded';
    if (label === 'PMS') return `${formatVolume(split.pmsMilli)} L`;
    if (label === 'AGO') return `${formatVolume(split.agoMilli)} L`;
    if (label === 'Other fuels')
      return `${formatVolume(split.otherFuels.reduce((sum, fuel) => sum + fuel.soldMilli, 0n))} L`;
    const unit = split.otherUnits.find((fuel) => fuel.name === label);
    const named = overview.totals.fuels.find((fuel) => fuel.name === label);
    return `${formatQuantity(unit?.soldMilli ?? 0n)} ${named?.unit ?? ''}`.trim();
  };
  const cash = differenceOf(overview.figures.cashDifferenceKobo);
  const footer = [
    <strong key="name">Total</strong>,
    ...fuels.map((column) => <strong key={column.label}>{totalFuel(column.label)}</strong>),
    <strong key="sales">
      <Amount kobo={recorded ? overview.totals.salesKobo : null} />
    </strong>,
    ...(shop
      ? [
          <strong key="shop">
            <Amount kobo={overview.figures.shopKobo} />
          </strong>,
        ]
      : []),
    <span key="cash" className={`diff ${cash.tone}`}>
      {cash.mark ? <Mark>{cash.mark}</Mark> : null}
      <strong>{cash.words}</strong>
    </span>,
    <CardDay key="card" kobo={overview.figures.cardDifferenceKobo} />,
    <WetStockDay key="wet" wetStock={overview.figures.wetStock} />,
    <ExpensesDay key="expenses" expenses={overview.figures.expenses} />,
    alertsText(overview.figures.alerts),
    overview.stations.some((station) => station.lateSync) ? 'Incomplete' : '',
  ];
  return (
    <Card title={title} className="stations-today">
      <DataTable
        caption={title}
        columns={columns}
        rows={stationsTodayRows(overview)}
        rowKey={(row) => row.stationId}
        empty="No station has a shift yet."
        footer={footer}
      />
    </Card>
  );
}

/** RPT-14: All stations, or one, kept in the address as `station`; the shared field, as on Shifts. */
export function StationPicker({
  stations,
  value,
  onChange,
}: {
  stations: readonly { id: string; name: string }[];
  value: string | null;
  onChange: (stationId: string) => void;
}) {
  return (
    <select
      className="field"
      aria-label="Station"
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">All stations</option>
      {stations.map((each) => (
        <option key={each.id} value={each.id}>
          {each.name}
        </option>
      ))}
    </select>
  );
}
