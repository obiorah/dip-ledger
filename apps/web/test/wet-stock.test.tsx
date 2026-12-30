import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  DeliveryItem,
  ToleranceList,
  WetStockDay,
  WetStockDayTank,
  WetStockTrend,
  WetStockTrendDay,
} from '@dip-ledger/contracts';
import {
  DeliveryCard,
  DeliveryTable,
  ReconciliationTable,
  TanksTodayTable,
  TolerancesCard,
  TrendChart,
  TrendTable,
} from '../components/wet-stock';
import {
  bpText,
  claimInputOf,
  costInputOf,
  quantityText,
  tankStates,
  toleranceBpOf,
  trendDayText,
  trendGeometry,
  trendSummary,
} from '../lib/wet-stock';
import { can, PAGES } from '../lib/session';

const nothing = () => Promise.resolve(true);

const tank = (more: Partial<WetStockDayTank> = {}): WetStockDayTank => ({
  tankId: 't1',
  tankName: 'Tank 1',
  productId: 'pms',
  productName: 'PMS',
  unit: 'litre',
  openingMilli: '20000000',
  receivedMilli: '0',
  transfersInMilli: '0',
  meterSalesMilli: '120500',
  pumpTestsMilli: '20000',
  bulkSalesMilli: '0',
  transfersOutMilli: '0',
  expectedClosingMilli: '19879500',
  closingMilli: '19870000',
  openingPhotoDipId: null,
  closingPhotoDipId: null,
  varianceMilli: '-9500',
  varianceBp: '-788',
  toleranceBp: 50,
  status: 'loss',
  final: true,
  waitingShifts: 0,
  missing: [],
  ...more,
});

const trendDay = (tradingDay: string, more: Partial<WetStockTrendDay> = {}): WetStockTrendDay => ({
  tradingDay,
  varianceMilli: null,
  varianceBp: null,
  status: null,
  final: false,
  ...more,
});

const trendTank: WetStockTrend['tanks'][number] = {
  tankId: 't1',
  tankName: 'Tank 1',
  productName: 'PMS',
  unit: 'litre',
  toleranceBp: 50,
  days: [
    trendDay('2026-12-24'),
    trendDay('2026-12-25', {
      varianceMilli: '3000',
      varianceBp: '20',
      status: 'within',
      final: true,
    }),
    trendDay('2026-12-26', {
      varianceMilli: '-9500',
      varianceBp: '-788',
      status: 'loss',
      final: true,
    }),
    trendDay('2026-12-27', {
      varianceMilli: '1500',
      varianceBp: '90',
      status: 'gain',
      final: false,
    }),
  ],
};

const delivery = (more: Partial<DeliveryItem> = {}): DeliveryItem => ({
  id: 'd1',
  tradingDay: '2026-12-26',
  productId: 'pms',
  productName: 'PMS',
  depot: 'Apapa',
  supplier: 'Coastal Oil',
  waybillNo: 'WB-104',
  truckNo: 'LND 123 XA',
  driverName: 'Musa Bello',
  sealNumbers: '1101, 1102',
  waybillMilli: '33000000',
  receivedMilli: '32800000',
  shortMilli: '200000',
  dischargeStartedAt: '2026-12-26T09:00:00Z',
  dischargeEndedAt: '2026-12-26T09:40:00Z',
  receivedBy: 'Ada Obi',
  tanks: [
    { tankId: 't1', tankName: 'Tank 1', receivedMilli: '32800000', soldDuringMilli: '40000' },
  ],
  claim: {
    id: 'c1',
    shortMilli: '200000',
    note: 'Seal 1102 broken',
    status: 'open',
    amountKobo: null,
    decisionNote: null,
  },
  cost: { latest: null, averageAfterMillikobo: null, costMissing: true },
  ...more,
});

describe('the words of a tank (WET-08)', () => {
  it('WET-08 writes signed quantities and shares of sales', () => {
    expect(quantityText('-9500', 'litre')).toBe('−9.5 L');
    expect(quantityText('19879500', 'litre')).toBe('19,879.5 L');
    expect(quantityText('2500', 'kg')).toBe('2.5 kg');
    expect(quantityText(null, 'litre')).toBe('');
    expect(bpText('-788')).toBe('−7.88%');
    expect(bpText('20')).toBe('+0.20%');
    expect(bpText('0')).toBe('0.00%');
    expect(bpText(50, false)).toBe('0.50%');
  });

  it('WET-07 never estimates a missing dip and says what the day waits for', () => {
    expect(
      tankStates(tank({ status: null, missing: ['closing_dip'], waitingShifts: 2, final: false })),
    ).toEqual([
      { tone: 'wait', words: 'Dip missing' },
      { tone: 'wait', words: 'Waiting for 2 shifts' },
    ]);
    expect(tankStates(tank({ status: 'within' }))).toEqual([
      { tone: 'closed', words: 'Within limit' },
    ]);
    expect(tankStates(tank({ status: 'gain' }))[0]?.words).toBe('Gain beyond limit');
  });

  it('WET-08 shows opening, received, meter sales, pump tests, bulk sales, transfers, expected, closing, variance and status', () => {
    const day: WetStockDay = { stationId: 's', tradingDay: '2026-12-26', tanks: [tank()] };
    const html = renderToStaticMarkup(<ReconciliationTable day={day} />);
    for (const heading of [
      'Opening dip',
      'Received',
      'Meter sales',
      'Pump tests',
      'Bulk sales',
      'Transfers',
      'Expected closing',
      'Closing dip',
      'Variance',
      'Status',
    ])
      expect(html).toContain(`>${heading}<`);
    expect(html).toContain('20,000.0 L');
    expect(html).toContain('19,879.5 L');
    expect(html).toContain('−9.5 L');
    expect(html).toContain('−7.88%');
    expect(html).toContain('Loss beyond limit');
    expect(html).toContain('Limit ±0.50%');
  });

  it('WET-01 offers the photo of a dip beside its figure, only where one is kept', () => {
    const day: WetStockDay = {
      stationId: 's',
      tradingDay: '2026-12-26',
      tanks: [tank({ closingPhotoDipId: '0193f5d2-0000-4000-8000-000000000099' })],
    };
    const html = renderToStaticMarkup(<ReconciliationTable day={day} />);
    expect(html).toContain('aria-label="See the photo of the closing dip"');
    expect(html).not.toContain('See the photo of the opening dip');
  });

  it('WET-07 shows Dip missing with no closing figure', () => {
    const day: WetStockDay = {
      stationId: 's',
      tradingDay: '2026-12-27',
      tanks: [
        tank({
          closingMilli: null,
          varianceMilli: null,
          varianceBp: null,
          status: null,
          final: false,
          missing: ['closing_dip'],
        }),
      ],
    };
    const html = renderToStaticMarkup(<ReconciliationTable day={day} />);
    expect(html).toContain('Dip missing');
    expect(html).not.toContain('Loss beyond limit');
  });
});

describe('the 30-day trend (WET-12)', () => {
  it('WET-12 draws gains above zero, losses below and missing days as a mark on the line', () => {
    // A 2.00% limit: 7.88% is within 5 times it, so the chart looks as it did before the cap.
    const geometry = trendGeometry(trendTank.days, 200, 600, 160);
    expect(geometry.zeroY).toBe(80);
    // The largest share is 7.88%: it reaches the edge of the plot.
    expect(geometry.scaleBp).toBe(788);
    expect(geometry.anyCut).toBe(false);
    expect(geometry.anyNoSales).toBe(false);
    const [missing, within, loss, gain] = geometry.bars;
    expect(missing?.kind).toBe('missing');
    // 0.20% on an axis of 7.88% over 80 units: 2 units.
    expect(within).toMatchObject({ kind: 'gain', y: 78, height: 2 });
    expect(loss).toMatchObject({ kind: 'loss', y: 80, height: 80 });
    expect(gain).toMatchObject({ kind: 'gain', final: false });
    // Bars stay at most 24 wide, with air between them.
    expect(geometry.bars.every((bar) => bar.width <= 24)).toBe(true);
    expect(geometry.bars.every((bar) => bar.mark === null)).toBe(true);
    // The limit lines are where 2.00% is.
    expect(geometry.limitUpY).toBe(80 - Math.floor((200 * 80) / 788));
  });

  it('WET-12 BR-WET-03 caps the axis at 5 times the limit and cuts a larger bar at the edge', () => {
    // The same days on a 0.50% limit: 7.88% is more than 5 times it.
    const geometry = trendGeometry(trendTank.days, 50, 600, 160);
    expect(geometry.scaleBp).toBe(250);
    const [, within, loss] = geometry.bars;
    // 0.20% on an axis of 2.50% over 80 units: 6 units.
    expect(within).toMatchObject({ kind: 'gain', y: 74, height: 6, mark: null });
    expect(loss).toMatchObject({ kind: 'loss', y: 80, height: 80, mark: 'cut' });
    expect(geometry.anyCut).toBe(true);
    expect(geometry.limitUpY).toBe(64);
    expect(geometry.limitDownY).toBe(96);
  });

  // The two days found on the demo, 30 Dec 2026.
  const extremeTank: WetStockTrend['tanks'][number] = {
    ...trendTank,
    days: [
      trendDay('2026-12-27', {
        varianceMilli: '-880000',
        varianceBp: '-440000',
        status: 'loss',
        final: true,
      }),
      trendDay('2026-12-28', {
        varianceMilli: '-132000',
        varianceBp: null,
        status: 'loss',
        final: true,
      }),
      trendDay('2026-12-29', {
        varianceMilli: '3000',
        varianceBp: '20',
        status: 'within',
        final: true,
      }),
    ],
  };

  it('WET-12 BR-WET-03 draws 132 L lost with nothing sold as a mark at the bottom edge, with the litres in words', () => {
    const geometry = trendGeometry(extremeTank.days, 50, 600, 160);
    expect(geometry.bars[1]).toMatchObject({ kind: 'loss', y: 154, height: 6, mark: 'no-sales' });
    expect(geometry.anyNoSales).toBe(true);
    expect(trendDayText(extremeTank.days[1]!, 'litre')).toBe(
      '−132.0 L, no sales, Loss beyond limit',
    );
    const html = renderToStaticMarkup(<TrendChart tank={extremeTank} />);
    expect(html).toContain('Monday 28 December 2026: −132.0 L, no sales, Loss beyond limit');
    expect(html).toContain('Nothing sold: litres only');
  });

  it('WET-12 BR-WET-03 cuts 880 L lost on 20 L sold at the edge, and the words keep the true figure', () => {
    const geometry = trendGeometry(extremeTank.days, 50, 600, 160);
    // The axis stays at 2.50%, so the 0.20% day is still visible.
    expect(geometry.scaleBp).toBe(250);
    expect(geometry.bars[0]).toMatchObject({ kind: 'loss', y: 80, height: 80, mark: 'cut' });
    expect(geometry.bars[2]).toMatchObject({ kind: 'gain', height: 6 });
    expect(trendDayText(extremeTank.days[0]!, 'litre')).toBe(
      '−880.0 L, −4400.00%, Loss beyond limit',
    );
    const html = renderToStaticMarkup(<TrendChart tank={extremeTank} />);
    expect(html).toContain('Goes past ±2.50%');
    expect(html).toContain('class="cut"');
    const table = renderToStaticMarkup(<TrendTable tank={extremeTank} />);
    expect(table).toContain('−4400.00%');
    expect(table).toContain('−132.0 L');
  });

  it('WET-12 BR-WET-03 the count of days beyond the limit is the same with the marks', () => {
    expect(trendSummary(extremeTank.days)).toBe('3 days counted, 2 beyond the limit.');
  });

  it('WET-12 shows no cut or no-sales legend when no day needs one', () => {
    const html = renderToStaticMarkup(<TrendChart tank={{ ...trendTank, toleranceBp: 200 }} />);
    expect(html).not.toContain('Goes past');
    expect(html).not.toContain('Nothing sold');
    expect(html).not.toContain('class="cut"');
  });

  it('WET-12 keeps the limit lines inside the plot when every day is small', () => {
    const quiet = [
      trendDay('2026-12-27', {
        varianceMilli: '10',
        varianceBp: '1',
        status: 'within',
        final: true,
      }),
    ];
    const geometry = trendGeometry(quiet, 50, 600, 160);
    expect(geometry.scaleBp).toBe(100);
    expect(geometry.limitUpY).toBe(40);
    expect(geometry.limitDownY).toBe(120);
  });

  it('WET-12 says each day in words, for the tooltip, the screen reader and the table', () => {
    expect(trendDayText(trendTank.days[2]!, 'litre')).toBe('−9.5 L, −7.88%, Loss beyond limit');
    expect(trendDayText(trendTank.days[3]!, 'litre')).toBe(
      '1.5 L, +0.90%, Gain beyond limit, not final',
    );
    expect(trendDayText(trendTank.days[0]!, 'litre')).toBe('Dip missing');
    expect(trendSummary(trendTank.days)).toBe(
      '3 days counted, 2 beyond the limit, 1 with a dip missing.',
    );
  });

  it('WET-12 shows the chart with a legend, the limit and every day reachable by keyboard', () => {
    const html = renderToStaticMarkup(<TrendChart tank={trendTank} />);
    expect(html).toContain('Gain');
    expect(html).toContain('Loss');
    expect(html).toContain('Limit ±0.50%');
    expect(html.match(/tabindex="0"/g)).toHaveLength(4);
    expect(html).toContain('Saturday 26 December 2026: −9.5 L, −7.88%, Loss beyond limit');
  });

  it('WET-12 has the same days as a table, newest first', () => {
    const html = renderToStaticMarkup(<TrendTable tank={trendTank} />);
    expect(html.indexOf('Sunday 27 December 2026')).toBeLessThan(
      html.indexOf('Thursday 24 December 2026'),
    );
    expect(html).toContain('Dip missing');
    expect(html).toContain('Not yet');
  });
});

describe('tolerances (WET-09)', () => {
  const list: ToleranceList = {
    products: [
      { productId: 'pms', productName: 'PMS', toleranceBp: 50, source: 'default' },
      { productId: 'ago', productName: 'AGO', toleranceBp: 30, source: 'set' },
    ],
    tanks: [
      {
        tankId: 't1',
        tankName: 'Tank 1',
        stationId: 's',
        stationName: 'Ikeja',
        productId: 'pms',
        toleranceBp: 80,
      },
    ],
  };

  it('WET-09 reads a tolerance typed as a percent', () => {
    expect(toleranceBpOf('0.5')).toBe(50);
    expect(toleranceBpOf('0.25%')).toBe(25);
    expect(toleranceBpOf('0')).toBeNull();
    expect(toleranceBpOf('101')).toBeNull();
    expect(toleranceBpOf('0.123')).toBeNull();
  });

  it('WET-09 lists each fuel with its default or own tolerance and the tanks overriding it', () => {
    const html = renderToStaticMarkup(
      <TolerancesCard list={list} tanks={[tank()]} onSave={nothing} />,
    );
    expect(html).toContain('0.50% (default)');
    expect(html).toContain('0.30%');
    expect(html).toContain('Ikeja Tank 1: 0.80%');
    expect(html).toContain('Tank 1 only');
    expect(html).toContain('Save tolerance');
  });
});

describe('deliveries (WET-03 to WET-06, WET-11)', () => {
  it('WET-04 lists a short delivery with its claim, and WET-11 flags a missing cost to those who see costs', () => {
    const html = renderToStaticMarkup(
      <DeliveryTable
        deliveries={[delivery()]}
        seesCosts
        onManage={() => undefined}
        selected={null}
      />,
    );
    expect(html).toContain('Waybill WB-104');
    expect(html).toContain('33,000.0 L');
    expect(html).toContain('32,800.0 L');
    expect(html).toContain('200.0 L');
    expect(html).toContain('Claim open');
    expect(html).toContain('Cost missing');
    expect(html).toContain('Manage');
  });

  it('WET-06 shows no cost column to those who do not see costs', () => {
    const html = renderToStaticMarkup(
      <DeliveryTable
        deliveries={[delivery({ cost: null })]}
        seesCosts={false}
        onManage={null}
        selected={null}
      />,
    );
    expect(html).not.toContain('Cost missing');
    expect(html).not.toContain('>Cost<');
    expect(html).not.toContain('Manage');
  });

  it('WET-05 WET-06 shows the discharge, tanks, claim and cost forms to a supplier manager', () => {
    const html = renderToStaticMarkup(
      <DeliveryCard
        delivery={delivery()}
        seesCosts
        mayManage
        onCost={nothing}
        onClaim={nothing}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('LND 123 XA, Musa Bello');
    expect(html).toContain('with 40.0 L sold during the discharge');
    expect(html).toContain('Seal 1102 broken');
    expect(html).toContain('Enter the cost');
    expect(html).toContain('Close the claim');
  });

  it('WET-04 offers no claim form once the claim is settled', () => {
    const settled = delivery({
      claim: {
        ...delivery().claim!,
        status: 'settled',
        amountKobo: '1500000',
        decisionNote: 'Credit note 7',
      },
    });
    const html = renderToStaticMarkup(
      <DeliveryCard
        delivery={settled}
        seesCosts={false}
        mayManage
        onCost={nothing}
        onClaim={nothing}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('Claim settled');
    expect(html).toContain('Settled for ₦15,000.00');
    expect(html).not.toContain('Close the claim');
    expect(html).not.toContain('Enter the cost');
  });

  it('WET-06 reads a cost as typed, in kobo', () => {
    expect(costInputOf({ perUnit: '880.50', freight: '25,000', other: '', note: ' ' })).toEqual({
      productCostPerUnitKobo: '88050',
      freightKobo: '2500000',
      otherCostsKobo: '0',
      note: null,
    });
    expect(() => costInputOf({ perUnit: '', freight: '', other: '', note: '' })).toThrow(
      'Type the product cost per unit.',
    );
    expect(() => costInputOf({ perUnit: 'abc', freight: '', other: '', note: '' })).toThrow(
      /in naira/,
    );
  });

  it('WET-04 reads a claim decision, with an amount only when settled', () => {
    expect(claimInputOf({ status: 'settled', amount: '15,000', note: 'Credit note' })).toEqual({
      status: 'settled',
      amountKobo: '1500000',
      note: 'Credit note',
    });
    expect(claimInputOf({ status: 'written_off', amount: '99', note: 'Supplier refused' })).toEqual(
      {
        status: 'written_off',
        amountKobo: null,
        note: 'Supplier refused',
      },
    );
    expect(() => claimInputOf({ status: 'settled', amount: '', note: ' ' })).toThrow(
      'Type a note.',
    );
  });
});

describe('the Tanks card on Home and the menu (WET-07, WET-12)', () => {
  it('WET-07 shows litres in each tank by the books and yesterday’s result', () => {
    const html = renderToStaticMarkup(
      <TanksTodayTable
        several
        rows={[
          {
            stationId: 's',
            stationName: 'Ikeja',
            tank: tank({
              closingMilli: null,
              status: null,
              missing: ['closing_dip'],
              final: false,
            }),
            yesterday: trendTank.days[2]!,
          },
        ]}
      />,
    );
    expect(html).toContain('19,879.5 L');
    expect(html).toContain('Ikeja');
    expect(html).toContain('Loss beyond limit');
    expect(html).toContain('−9.5 L −7.88%');
  });

  it('WET-12 shows Tanks and Deliveries to whoever sees a station’s reports, stock-only grants too', () => {
    const storekeeper = {
      userId: 'u',
      activeTenantId: 't',
      businesses: [],
      permissions: { 'reports.station.view': ['s-1'] },
    } as unknown as Parameters<typeof can>[0];
    const shown = PAGES.filter((page) => can(storekeeper, page.permission)).map(
      (page) => page.label,
    );
    expect(shown).toContain('Tanks');
    expect(shown).toContain('Deliveries');
  });
});
