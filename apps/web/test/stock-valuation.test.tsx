import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StockLevelRow, StockMovements, StockValuation } from '@dip-ledger/contracts';
import { MovementsTable, ValuationTable } from '../components/stock-valuation';
import { StockLevelTable } from '../components/stock-receipts';
import { perUnitNaira, valuationCsv, valuationFileName } from '../lib/stock-valuation';
import { stockApi } from '../lib/stock-api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(1);
const WATER = uuid(10);
const BREAD = uuid(11);

const valuation = (more: Partial<StockValuation> = {}): StockValuation => ({
  stationId: STATION,
  stationName: 'Ikeja Road',
  day: '2026-12-28',
  today: '2026-12-30',
  at: '2026-12-29T04:59:59.999Z',
  totalValueKobo: '540000',
  costMissing: 1,
  rows: [
    {
      productId: WATER,
      productName: 'Eva water 75cl',
      unit: 'bottle',
      onHandMilli: '24000',
      averageMillikobo: '22500000',
      valueKobo: '540000',
    },
    {
      productId: BREAD,
      productName: 'Butter bread',
      unit: 'loaf',
      onHandMilli: '-2000',
      averageMillikobo: null,
      valueKobo: null,
    },
  ],
  onTheWay: { totalValueKobo: '0', costMissing: 0, rows: [] },
  ...more,
});

const away: StockValuation['onTheWay'] = {
  totalValueKobo: '270000',
  costMissing: 1,
  rows: [
    {
      productId: WATER,
      productName: 'Eva water 75cl',
      unit: 'bottle',
      quantityMilli: '12000',
      valueKobo: '270000',
    },
    {
      productId: BREAD,
      productName: 'Butter bread',
      unit: 'loaf',
      quantityMilli: '1000',
      valueKobo: null,
    },
  ],
};

describe('the stock value (INV-13)', () => {
  it('INV-13 INV-10 goods on the way from here show with their value, as a line outside the total', () => {
    const html = renderToStaticMarkup(<ValuationTable valuation={valuation({ onTheWay: away })} />);
    expect(html).toContain('On the way from here: ₦2,700.00');
    expect(html).toContain('Eva water 75cl: 12 bottles, ₦2,700.00');
    expect(html).toContain('Butter bread: 1 loaf, ');
    // The total is still the station's own stock.
    expect(html).toContain('₦5,400.00');
    expect(renderToStaticMarkup(<ValuationTable valuation={valuation()} />)).not.toContain(
      'On the way from here',
    );
    const lines = valuationCsv(valuation({ onTheWay: away }))
      .trimEnd()
      .split('\r\n');
    expect(lines.slice(3)).toEqual([
      'Ikeja Road,2026-12-28,Total,,,,5400.00',
      'Ikeja Road,2026-12-28,On the way from here: Eva water 75cl,bottle,12,,2700.00',
      'Ikeja Road,2026-12-28,On the way from here: Butter bread,loaf,1,,Cost missing',
      'Ikeja Road,2026-12-28,"On the way from here, not in the total",,,,2700.00',
    ]);
  });

  it('INV-13 shows each item at its average with the total, and an item without a cost as Cost missing, never ₦0', () => {
    const html = renderToStaticMarkup(<ValuationTable valuation={valuation()} />);
    expect(html).toContain('Eva water 75cl');
    expect(html).toContain('₦225.00 a bottle');
    expect(html).toContain('₦5,400.00');
    expect(html).toContain('Cost missing');
    expect(html).not.toContain('₦0.00');
    expect(html).toContain('Total, 2 items');
    expect(html).toContain('1 item has stock but no cost: it is not in the total.');
  });

  it('INV-13 a station with no shop stock that day says so', () => {
    const html = renderToStaticMarkup(
      <ValuationTable valuation={valuation({ rows: [], totalValueKobo: '0', costMissing: 0 })} />,
    );
    expect(html).toContain('The station had no shop stock then.');
    expect(html).not.toContain('Total,');
  });

  it('INV-13 shows a long valuation a page of 100 at a time', () => {
    const rows = Array.from({ length: 250 }, (_, n) => ({
      productId: uuid(100 + n),
      productName: `Item ${String(n).padStart(3, '0')}`,
      unit: 'piece',
      onHandMilli: '1000',
      averageMillikobo: '100000',
      valueKobo: '100',
    }));
    const html = renderToStaticMarkup(
      <ValuationTable valuation={valuation({ rows, costMissing: 0, totalValueKobo: '25000' })} />,
    );
    expect(html).toContain('Item 099');
    expect(html).not.toContain('Item 100');
    expect(html).toContain('1 to 100 of 250');
  });

  it('INV-13 the CSV has a line per item and the total, with Cost missing written out', () => {
    const csv = valuationCsv(valuation());
    const lines = csv.trimEnd().split('\r\n');
    expect(lines).toEqual([
      'Station,Day,Item,Unit,On hand,Average cost (₦),Value (₦)',
      'Ikeja Road,2026-12-28,Eva water 75cl,bottle,24,225.00,5400.00',
      "Ikeja Road,2026-12-28,Butter bread,loaf,'-2,Cost missing,Cost missing",
      'Ikeja Road,2026-12-28,Total,,,,5400.00',
    ]);
    expect(valuationFileName(valuation())).toBe('stock-value-Ikeja-Road-2026-12-28.csv');
    // An average in millikobo is shown to the kobo, half-up.
    expect(perUnitNaira('1500')).toBe('0.02');
    expect(perUnitNaira('1499')).toBe('0.01');
  });
});

const movements = (more: Partial<StockMovements> = {}): StockMovements => ({
  productId: WATER,
  productName: 'Eva water 75cl',
  unit: 'bottle',
  stationId: STATION,
  onHandMilli: '10000',
  total: 3,
  rows: [
    {
      id: uuid(52),
      type: 'sale',
      countsAt: '2026-12-29T09:00:00Z',
      occurredAt: '2026-12-29T09:00:00Z',
      quantityMilli: '-2000',
      onHandAfterMilli: '10000',
      reversesId: null,
    },
    {
      id: uuid(51),
      type: 'sale_void',
      countsAt: '2026-12-29T08:00:00Z',
      occurredAt: '2026-12-29T11:30:00Z',
      quantityMilli: '1000',
      onHandAfterMilli: '12000',
      reversesId: uuid(53),
    },
    {
      id: uuid(50),
      type: 'receipt',
      countsAt: '2026-12-29T07:00:00Z',
      occurredAt: '2026-12-29T07:00:00Z',
      quantityMilli: '12000',
      onHandAfterMilli: '12000',
      reversesId: null,
    },
  ],
  ...more,
});

describe('the movements of an item (INV-01)', () => {
  it('INV-01 lists each entry with what it was, in or out, and the stock on hand after it', () => {
    const html = renderToStaticMarkup(<MovementsTable movements={movements()} />);
    expect(html).toContain('+12 bottles');
    expect(html).toContain('-2 bottles');
    expect(html).toContain('10 bottles');
    // A reversal counts at the time of the entry it takes back, and says when it was recorded.
    expect(html).toContain('(recorded ');
    // No costs on the movements.
    expect(html).not.toContain('₦');
  });

  it('INV-01 says when only the latest entries are shown', () => {
    const html = renderToStaticMarkup(<MovementsTable movements={movements({ total: 900 })} />);
    expect(html).toContain('The latest 3 of 900 entries.');
  });

  it('INV-01 INV-05 the stock table offers movements, but not for an item being counted blind', () => {
    const row = (more: Partial<StockLevelRow>): StockLevelRow => ({
      productId: WATER,
      productName: 'Eva water 75cl',
      unit: 'bottle',
      onHandMilli: '10000',
      beingCounted: false,
      averageMillikobo: null,
      costMissing: false,
      incomingMilli: '0',
      outgoingMilli: '0',
      ...more,
    });
    const html = renderToStaticMarkup(
      <StockLevelTable
        rows={[
          row({}),
          row({
            productId: BREAD,
            productName: 'Butter bread',
            onHandMilli: null,
            beingCounted: true,
          }),
        ]}
        showsCost={false}
        onMovements={() => undefined}
      />,
    );
    expect(html).toContain('Movements of Eva water 75cl');
    expect(html).not.toContain('Movements of Butter bread');
    const without = renderToStaticMarkup(<StockLevelTable rows={[row({})]} showsCost={false} />);
    expect(without).not.toContain('Movements of');
  });
});

describe('the stock value and movements reach the API', () => {
  it('INV-13 INV-01 the valuation and the movements go to their routes', async () => {
    const calls: string[] = [];
    const json = async <T,>(method: string, path: string) => {
      calls.push(`${method} ${path}`);
      return {} as T;
    };
    const api = stockApi(json, async () => new Response());
    await api.valuation(STATION);
    await api.valuation(STATION, '2026-12-28');
    await api.movements(WATER, STATION);
    expect(calls).toEqual([
      `GET /mart/valuation?stationId=${STATION}`,
      `GET /mart/valuation?stationId=${STATION}&day=2026-12-28`,
      `GET /mart/stock/${WATER}/movements?stationId=${STATION}`,
    ]);
  });
});
