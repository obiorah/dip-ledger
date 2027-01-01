import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  Overview,
  OverviewShift,
  OverviewStation,
  OverviewTotals,
} from '@dip-ledger/contracts';
import {
  narrowOverview,
  pickedStation,
  StationPicker,
  StationsToday,
  stationsTodayRows,
} from '../components/stations-today';
import { dayFigures } from './support-overview';

const NOW = new Date('2026-12-24T15:00:00Z'); // 4:00 pm in Lagos

const totals = (more: Partial<OverviewTotals> = {}): OverviewTotals => ({
  salesKobo: '0',
  fuels: [],
  cashDifferenceKobo: '0',
  countedShifts: 0,
  waitingShifts: 0,
  openShifts: 0,
  reportAtClose: 0,
  paid: { cashKobo: '0', cardKobo: '0', transferKobo: '0' },
  ...more,
});
const fuel = (presetKey: string | null, name: string, soldMilli: string, unit = 'litre') => ({
  productId: name,
  name,
  presetKey,
  unit,
  soldMilli,
  valueKobo: '0',
});
const station = (more: Partial<OverviewStation> & { stationId: string }): OverviewStation => ({
  name: more.stationId,
  lastSyncedAt: '2026-12-24T14:40:00Z',
  lateSync: false,
  cardAlertKobo: null,
  cardAmounts: null,
  totals: totals(),
  figures: dayFigures(),
  ...more,
});
const shift = (shiftId: string, stationId: string): OverviewShift =>
  ({
    shiftId,
    stationId,
    stationName: stationId,
    attendantName: 'Musa Ibrahim',
    pumps: ['Pump 1'],
    openedAt: '2026-12-24T06:00:00Z',
    closedAt: null,
    mode: 'per_transaction',
    status: 'open',
    salesKobo: '0',
    varianceKobo: null,
    cardAlertKobo: null,
    cardAmounts: null,
    tradingDay: '2026-12-24',
  }) as OverviewShift;

const ikeja = station({
  stationId: 'ikeja',
  name: 'Ikeja',
  totals: totals({
    salesKobo: '200000000',
    fuels: [
      fuel('PMS', 'PMS', '2000000'),
      fuel('AGO', 'AGO', '500000'),
      fuel(null, 'LPG', '30000', 'kg'),
    ],
    cashDifferenceKobo: '-500000',
    countedShifts: 2,
    paid: { cashKobo: '150000000', cardKobo: '50000000', transferKobo: '0' },
  }),
  cardAlertKobo: '-120000',
  figures: dayFigures({
    shopKobo: '1500000',
    cashDifferenceKobo: '-500000',
    cardDifferenceKobo: '-120000',
    wetStock: {
      varianceMilli: '-130000',
      missing: 1,
      otherUnits: [{ unit: 'kg', varianceMilli: '-2000' }],
    },
    expenses: { approvedKobo: '4500000', pendingKobo: '8500000' },
    alerts: [
      { kind: 'waiting', count: 2 },
      { kind: 'card', count: 1 },
    ],
  }),
});
const lekki = station({
  stationId: 'lekki',
  name: 'Lekki',
  lastSyncedAt: '2026-12-24T07:10:00Z',
  lateSync: true,
  totals: totals({
    salesKobo: '100000000',
    fuels: [fuel('PMS', 'PMS', '1000000')],
    cashDifferenceKobo: '-2000000',
    countedShifts: 1,
    paid: { cashKobo: '100000000', cardKobo: '0', transferKobo: '0' },
  }),
  figures: dayFigures({
    cashDifferenceKobo: '-2000000',
    alerts: [{ kind: 'sync', count: 1 }],
  }),
});
const ajah = station({ stationId: 'ajah', name: 'Ajah', lastSyncedAt: null });
const company: Overview = {
  tradingDay: '2026-12-24',
  today: true,
  figures: dayFigures({
    shopKobo: '1500000',
    cashDifferenceKobo: '-2500000',
    cardDifferenceKobo: '-120000',
    wetStock: {
      varianceMilli: '-130000',
      missing: 1,
      otherUnits: [{ unit: 'kg', varianceMilli: '-2000' }],
    },
    expenses: { approvedKobo: '4500000', pendingKobo: '8500000' },
    alerts: [
      { kind: 'waiting', count: 2 },
      { kind: 'card', count: 1 },
      { kind: 'sync', count: 1 },
    ],
  }),
  stations: [ikeja, lekki, ajah],
  totals: totals({
    salesKobo: '300000000',
    fuels: [
      fuel('PMS', 'PMS', '3000000'),
      fuel('AGO', 'AGO', '500000'),
      fuel(null, 'LPG', '30000', 'kg'),
    ],
    cashDifferenceKobo: '-2500000',
    countedShifts: 3,
    paid: { cashKobo: '250000000', cardKobo: '50000000', transferKobo: '0' },
  }),
  shifts: [shift('s1', 'ikeja'), shift('s2', 'lekki')],
};
const shiftsHref = (id: string) => `/shifts?station=${id}`;
const html = (overview = company, hrefOf = shiftsHref) =>
  renderToStaticMarkup(<StationsToday overview={overview} hrefOf={hrefOf} now={NOW} />);
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
/** The desk table's rows, each cell's text. */
const cells = (markup: string) =>
  [...markup.split('<ul')[0]!.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((row) =>
    [...row[1]!.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/g)].map((cell) => text(cell[1]!).trim()),
  );

describe('RPT-01 Stations today', () => {
  it('RPT-01 the largest shortage first, a station with nothing counted last, and a total row', () => {
    expect(stationsTodayRows(company).map((row) => row.name)).toEqual(['Lekki', 'Ikeja', 'Ajah']);
    const table = cells(html());
    expect(table[0]).toEqual([
      'Station',
      'PMS',
      'AGO',
      'LPG',
      'Fuel sales',
      'Shop sales',
      'Cash difference',
      'Card difference',
      'Stock loss or gain',
      'Expenses',
      'Open alerts',
      'Last sync',
    ]);
    expect(table.map((row) => row[0])).toEqual(['Station', 'Lekki', 'Ikeja', 'Ajah', 'Total']);
    expect(table[2]).toEqual([
      'Ikeja',
      '2,000.0 L',
      '500.0 L',
      '30 kg',
      '₦2,000,000.00',
      '₦15,000.00',
      'Short ₦5,000.00',
      'Short ₦1,200.00',
      '−130.0 L 1 tank not dipped −2.0 kg',
      '₦45,000.00 ₦85,000.00 waiting',
      '2 counts to decide, 1 card difference',
      '3:40 pm',
    ]);
    expect(table[3]!.slice(4)).toEqual([
      '₦0.00',
      '₦0.00',
      'Not counted yet',
      'No total entered',
      'No dips yet',
      '₦0.00',
      'None',
      'Never',
    ]);
  });

  it('RPT-01 the station rows add up to the company totals', () => {
    const table = cells(html());
    const total = table.at(-1)!;
    expect(total).toEqual([
      'Total',
      '3,000.0 L',
      '500.0 L',
      '30 kg',
      '₦3,000,000.00',
      '₦15,000.00',
      'Short ₦25,000.00',
      'Short ₦1,200.00',
      '−130.0 L 1 tank not dipped −2.0 kg',
      '₦45,000.00 ₦85,000.00 waiting',
      '2 counts to decide, 1 card difference, 1 late sync',
      // RPT-01: a station has not synced for six hours.
      'Incomplete',
    ]);
    // Each figure of the total row is the sum of the station rows above it.
    const sum = (key: 'salesKobo' | 'cashDifferenceKobo') =>
      company.stations.reduce((all, each) => all + BigInt(each.totals[key]), 0n);
    expect(sum('salesKobo')).toBe(BigInt(company.totals.salesKobo));
    expect(sum('cashDifferenceKobo')).toBe(BigInt(company.totals.cashDifferenceKobo));
  });

  it('RPT-01 RPT-13 a station where nobody recorded anything is words in every column, never 0', () => {
    const none = station({
      stationId: 'epe',
      name: 'Epe',
      figures: dayFigures({
        fuelRecorded: false,
        shopKobo: null,
        expenses: { approvedKobo: null, pendingKobo: '0' },
      }),
    });
    const rendered = renderToStaticMarkup(
      <StationsToday
        overview={{ ...company, stations: [ikeja, none] }}
        hrefOf={(id) => `/shifts?station=${id}`}
        now={NOW}
      />,
    );
    const row = cells(rendered).find((each) => each[0] === 'Epe')!;
    expect(row.filter((cell) => cell === 'Not recorded').length).toBeGreaterThanOrEqual(5);
    expect(row.join(' ')).not.toMatch(/₦|\d L|\d kg/);
  });

  it('RPT-01 LPG, sold by the kg, is never added to the litres', () => {
    const table = cells(html());
    const litres = table.slice(1, -1).map((row) => row[1]! + row[2]!);
    expect(litres.join(' ')).not.toContain('30');
    expect(table.at(-1)![3]).toBe('30 kg');
    // Without LPG sold anywhere, no LPG column.
    const noGas = { ...company, stations: [lekki, ajah] };
    expect(cells(html(noGas))[0]).not.toContain('LPG');
  });

  it('RPT-01 a station not synced for six hours has the late mark beside its last sync', () => {
    const lekkiRow = cells(html())[1]!;
    expect(lekkiRow[11]).toBe('8:10 am Late');
    expect(cells(html())[2]![11]).not.toContain('Late');
  });

  it('RPT-01 a station’s name opens Shifts filtered to it, or Shift reports for today without Shifts', () => {
    expect(html()).toContain('href="/shifts?station=lekki"');
    const reports = html(company, (id) => `/shift-reports?station=${id}&day=2026-12-24`);
    expect(reports).toContain('href="/shift-reports?station=lekki&amp;day=2026-12-24"');
  });
});

describe('RPT-14 the station picker on Home', () => {
  it('RPT-14 one station picked: its figures, how its customers paid and its shifts only', () => {
    const one = narrowOverview(company, 'ikeja');
    expect(one.totals).toEqual(ikeja.totals);
    expect(one.totals.paid).toEqual(ikeja.totals.paid);
    expect(one.stations.map((each) => each.stationId)).toEqual(['ikeja']);
    expect(one.shifts.map((each) => each.shiftId)).toEqual(['s1']);
    expect(narrowOverview(company, null)).toBe(company);
  });

  it('RPT-14 a station that is not the person’s in the address is All stations', () => {
    const mine = [{ id: 'ikeja' }, { id: 'lekki' }];
    expect(pickedStation('ikeja', mine)).toBe('ikeja');
    expect(pickedStation('ajah', mine)).toBeNull();
    expect(pickedStation(null, mine)).toBeNull();
    expect(narrowOverview(company, 'nowhere')).toBe(company);
  });

  it('RPT-14 the picker offers All stations, then each of the person’s stations', () => {
    const markup = renderToStaticMarkup(
      <StationPicker
        stations={[
          { id: 'ikeja', name: 'Ikeja' },
          { id: 'lekki', name: 'Lekki' },
        ]}
        value="lekki"
        onChange={() => undefined}
      />,
    );
    expect(text(markup).trim()).toBe('All stations Ikeja Lekki');
    expect(markup).toContain('aria-label="Station"');
    expect(markup).toMatch(/<option value="lekki" selected="">/);
  });
});

describe('RPT-14 Needs you while one station is picked', () => {
  it('RPT-14 Needs you still lists every station, and says so', async () => {
    const { NeedsCard } = await import('../components/home');
    const card = (allStations: boolean) =>
      text(
        renderToStaticMarkup(
          <NeedsCard
            needs={[]}
            onShift={() => undefined}
            onSeeAll={() => undefined}
            allStations={allStations}
          />,
        ),
      );
    expect(card(true)).toContain('All done, at all stations');
    expect(card(false)).not.toContain('at all stations');
  });
});
