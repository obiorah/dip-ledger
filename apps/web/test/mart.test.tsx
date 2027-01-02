import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PromotionRow, QuickKeySet, TillSummary } from '@dip-ledger/contracts';
import {
  PromotionSetup,
  PromotionTable,
  QuickKeysEditor,
  TillLimitsForm,
  TillCard,
  TillTable,
} from '../components/mart';
import {
  draftOf,
  keyLabel,
  keysOf,
  percentText,
  percentToBp,
  promotionInputOf,
  promotionOffer,
  promotionStatus,
  tillLimitsText,
  tillSettingsOf,
  tillPage,
  tillStatus,
} from '../lib/mart';

const nothing = () => undefined;

const set: QuickKeySet = {
  stationId: 'st',
  mayEdit: true,
  items: [
    {
      id: 'water',
      name: 'Table water',
      unit: 'Bottle',
      packs: [{ id: 'pack', name: 'Pack of 12' }],
    },
    { id: 'bread', name: 'Bread', unit: 'Loaf', packs: [] },
  ],
  keys: [
    { page: 2, position: 3, productId: 'bread', unitId: null, name: 'Bread', unitName: 'Loaf' },
    {
      page: 1,
      position: 1,
      productId: 'water',
      unitId: 'pack',
      name: 'Table water',
      unitName: 'Pack of 12',
    },
    { page: 1, position: 2, productId: 'gone', unitId: null, name: 'Old soap', unitName: 'Bar' },
  ],
};

const till = (more: Partial<TillSummary> = {}): TillSummary => ({
  id: 't',
  stationId: 'st',
  cashierId: 'c',
  cashierName: 'Ada Obi',
  status: 'pending_approval',
  openedAt: '2026-12-26T07:00:00Z',
  tradingDay: '2026-12-26',
  openingFloatKobo: '1000000',
  sales: 1,
  salesKobo: '107500',
  count: {
    id: 'k',
    attempt: 1,
    cashSalesKobo: '107500',
    cashRefundsKobo: '0',
    openingFloatKobo: '1000000',
    cardKobo: '0',
    transferKobo: '0',
    expectedCashKobo: '1107500',
    declaredCashKobo: '1100000',
    varianceKobo: '-7500',
    band: 'manager',
    closedAt: '2026-12-26T19:00:00Z',
    countedBy: 'Ada Obi',
    decision: null,
  },
  shiftId: null,
  ...more,
});

describe('POS-02 the quick keys on the Mart page', () => {
  it('POS-02 keeps the saved keys in page and position order, and names each by item and pack', () => {
    const draft = draftOf(set);
    expect(keysOf(draft)).toEqual([
      { page: 1, position: 1, productId: 'water', unitId: 'pack' },
      { page: 1, position: 2, productId: 'gone', unitId: null },
      { page: 2, position: 3, productId: 'bread', unitId: null },
    ]);
    expect(keyLabel(set, { productId: 'water', unitId: 'pack' })).toEqual({
      name: 'Table water',
      unit: 'Pack of 12',
    });
    expect(keyLabel(set, { productId: 'water', unitId: null })).toEqual({
      name: 'Table water',
      unit: 'Bottle',
    });
    // An item no longer sold keeps its saved name until the key is changed.
    expect(keyLabel(set, { productId: 'gone', unitId: null })).toEqual({
      name: 'Old soap',
      unit: 'Bar',
    });
  });

  it('POS-02 shows twelve keys a page, and only someone who may change them gets Save', () => {
    const html = renderToStaticMarkup(<QuickKeysEditor set={set} onSave={nothing} />);
    expect(html.match(/<li>/g)).toHaveLength(12);
    expect(html).toContain('Save keys');
    expect(html).toContain('Key 1: Table water, Pack of 12');
    const viewOnly = renderToStaticMarkup(
      <QuickKeysEditor set={{ ...set, mayEdit: false }} onSave={nothing} />,
    );
    expect(viewOnly).not.toContain('Save keys');
    expect(viewOnly).not.toContain('<button type="button" class="key"');
    expect(viewOnly).toContain('Only someone who sets up the station changes the keys.');
  });
});

describe('POS-06 POS-09 BR-MRT-04 the till limits', () => {
  it('POS-06 reads a discount limit as a percent, kept in basis points', () => {
    expect(percentToBp('5')).toBe(500);
    expect(percentToBp('12.5')).toBe(1250);
    expect(percentToBp('0.25%')).toBe(25);
    expect(percentToBp('100')).toBe(10_000);
    expect(percentToBp('100.01')).toBeNull();
    expect(percentToBp('1.234')).toBeNull();
    expect(percentToBp('-1')).toBeNull();
    expect([0, 25, 500, 1250, 10_000].map(percentText)).toEqual(['0', '0.25', '5', '12.5', '100']);
  });

  it('POS-09 BR-MRT-04 turns the typed limits into kobo, and refuses an owner limit below the manager’s', () => {
    expect(
      tillSettingsOf({
        float: '10,000',
        discount: '5',
        returns: '0',
        tier1: '1,000',
        tier2: '10,000.50',
      }),
    ).toEqual({
      tillOpeningFloatKobo: '1000000',
      cashierDiscountLimitBp: 500,
      cashierReturnLimitKobo: '0',
      tillVarianceTier1Kobo: '100000',
      tillVarianceTier2Kobo: '1000050',
    });
    const typed = { float: '0', discount: '0', returns: '0', tier1: '2', tier2: '1' };
    expect(() => tillSettingsOf(typed)).toThrow(
      'The owner limit can’t be below the manager limit.',
    );
    expect(() => tillSettingsOf({ ...typed, tier1: '1', discount: 'ten' })).toThrow(/percent/);
    expect(() => tillSettingsOf({ ...typed, tier1: '1', returns: '1.234' })).toThrow(
      /return limit/,
    );
  });

  it('BR-MRT-04 shows the limits to someone who may not change them, without Save', () => {
    const settings = {
      tillOpeningFloatKobo: '0',
      cashierDiscountLimitBp: 500,
      cashierReturnLimitKobo: '0',
      tillVarianceTier1Kobo: '100000',
      tillVarianceTier2Kobo: '1000000',
    };
    expect(tillLimitsText(settings)).toBe(
      'A till closes by itself up to ₦1,000.00 of difference; a station manager approves up to ₦10,000.00; above that, an owner.',
    );
    const html = renderToStaticMarkup(
      <TillLimitsForm settings={settings} mayChange={false} onSave={nothing} />,
    );
    expect(html).not.toContain('Save till limits');
    expect(html).toContain('disabled');
  });
});

describe('POS-11 the day’s tills', () => {
  it('POS-11 says who decides a till that waits, and when it went back for a recount', () => {
    expect(tillStatus(till())).toEqual({ tone: 'wait', label: 'Waiting for a manager' });
    expect(tillStatus(till({ count: { ...till().count!, band: 'owner' } })).label).toBe(
      'Waiting for an owner',
    );
    const sentBack = till({
      count: {
        ...till().count!,
        decision: {
          decision: 'recount',
          comment: 'Count again',
          by: 'Owner',
          at: '2026-12-26T20:00:00Z',
        },
      },
    });
    expect(tillStatus(sentBack)).toEqual({ tone: 'back', label: 'Sent back for recount' });
    expect(tillStatus(till({ status: 'open', count: null })).label).toBe('Open');
    expect(tillStatus(till({ status: 'closed' })).label).toBe('Closed');
  });

  it('POS-11 lists each till with its sales and its difference', () => {
    const html = renderToStaticMarkup(<TillTable tills={[till()]} onOpen={nothing} />);
    expect(html).toContain('Ada Obi');
    expect(html).toContain('₦1,075.00');
    expect(html).toContain('Short ₦75.00');
    expect(html).toContain('Waiting for a manager');
    expect(renderToStaticMarkup(<TillTable tills={[]} onOpen={nothing} />)).toContain(
      'No till was opened at this station on this day.',
    );
  });

  it('EXP1-03 lists a till by its difference after expenses, once an expense was decided after the count', () => {
    const after = {
      expectedCashKobo: '100000',
      varianceKobo: '0',
      band: 'automatic',
      at: '2026-12-26T21:00:00Z',
    };
    const html = renderToStaticMarkup(
      <TillTable
        tills={[till({ count: { ...till().count!, afterExpenses: after } })]}
        onOpen={nothing}
      />,
    );
    expect(html).not.toContain('Short ₦75.00');
    expect(html).toContain('No difference');
  });

  it('POS-12 marks a forecourt till as counted with the shift and links to the shift', () => {
    const html = renderToStaticMarkup(
      <TillTable
        tills={[till({ shiftId: 'sh1', status: 'open', count: null })]}
        onOpen={nothing}
      />,
    );
    expect(html).toContain('Forecourt, counted with the shift');
    expect(html).toContain('href="/shifts?shift=sh1"');
  });
});

describe('RPT-09 a shop till’s card terminals (PRD-GAPS 112)', () => {
  const card = (more: object = {}) => ({
    terminals: [{ label: 'POS 3', totalKobo: '250000', changes: [] }],
    cardSalesKobo: '240000',
    differenceKobo: '10000',
    alert: false,
    basis: 'shift' as const,
    mayEnter: true,
    mayReplace: true,
    ...more,
  });
  const html = (more: object = {}) => renderToStaticMarkup(<TillCard card={card(more)} />);

  it('RPT-09 shows the totals, the card sales and the difference of the till', () => {
    expect(html()).toContain('POS 3');
    expect(html()).toContain('Terminals ₦100.00 above the card sales');
    expect(html()).not.toContain('this shift');
  });

  it('RPT-09 a till without totals reads "No terminal total entered", and a shared terminal points to the day', () => {
    const none = html({ terminals: [], differenceKobo: null, basis: null });
    expect(none).toContain('No terminal total entered');
    expect(none).not.toContain('0.00 ');
    const shared = html({ differenceKobo: null, basis: 'day' });
    expect(shared).toContain('Checked in the day’s terminal totals');
    expect(shared).toContain('The forecourt used one of these terminals too');
  });
});

describe('POS-06 promotions on the Mart page', () => {
  const promotion = (more: Partial<PromotionRow> = {}): PromotionRow => ({
    id: 'p',
    stationId: 'st',
    kind: 'buy_x_get_y',
    name: 'Water week',
    productId: 'water',
    productName: 'Table water',
    productBaseUnit: 'Bottle',
    buyQuantityMilli: '3000',
    freeProductId: 'bread',
    freeProductName: 'Bread',
    freeBaseUnit: 'Loaf',
    freeQuantityMilli: '1000',
    minFuelKobo: null,
    startsAt: '2026-12-26T07:00:00Z',
    endsAt: '2026-12-31T22:00:00Z',
    cancelledAt: null,
    givenCount: 4,
    ...more,
  });

  it('POS-06 says what each promotion gives, and whether it is running', () => {
    expect(promotionOffer(promotion())).toBe(
      'Buy 3 Bottles of Table water, get 1 Loaf of Bread free',
    );
    expect(
      promotionOffer(
        promotion({
          kind: 'fuel_free_item',
          productId: null,
          productName: null,
          minFuelKobo: '500000',
        }),
      ),
    ).toBe('A fuel sale above ₦5,000.00 gets 1 Loaf of Bread free');
    const at = new Date('2026-12-27T12:00:00Z');
    expect(promotionStatus(promotion(), at).label).toBe('Running');
    expect(promotionStatus(promotion({ startsAt: '2026-12-28T00:00:00Z' }), at).label).toBe(
      'Coming',
    );
    expect(promotionStatus(promotion({ endsAt: '2026-12-27T11:59:00Z' }), at).label).toBe('Ended');
    expect(promotionStatus(promotion({ cancelledAt: '2026-12-27T08:00:00Z' }), at).label).toBe(
      'Stopped',
    );
  });

  it('POS-06 turns the form into whole quantities, kobo and Lagos times, and refuses what is missing', () => {
    const form = {
      kind: 'buy_x_get_y' as const,
      name: ' Water week ',
      productId: 'water',
      buy: '3',
      freeProductId: 'bread',
      free: '1',
      minFuel: '',
      startsAt: '2026-12-27T08:00',
      endsAt: '2026-12-31T22:00',
    };
    expect(promotionInputOf('st', form)).toEqual({
      stationId: 'st',
      kind: 'buy_x_get_y',
      name: 'Water week',
      productId: 'water',
      buyQuantityMilli: '3000',
      freeProductId: 'bread',
      freeQuantityMilli: '1000',
      minFuelKobo: null,
      startsAt: '2026-12-27T08:00:00+01:00',
      endsAt: '2026-12-31T22:00:00+01:00',
    });
    expect(
      promotionInputOf('st', { ...form, kind: 'fuel_free_item', minFuel: '5,000', buy: '' }),
    ).toMatchObject({ productId: null, buyQuantityMilli: null, minFuelKobo: '500000' });
    expect(() => promotionInputOf('st', { ...form, buy: '0' })).toThrow(/above zero/);
    expect(() => promotionInputOf('st', { ...form, productId: '' })).toThrow(/item to buy/);
    expect(() => promotionInputOf('st', { ...form, endsAt: form.startsAt })).toThrow(/end after/);
  });

  it('POS-06 offers Stop only to someone who sets prices, and only on a promotion still to run', () => {
    // The table reads the real clock, so the running promotion must end well after any day CI runs.
    const rows = [
      promotion({ endsAt: '2099-12-31T22:00:00Z' }),
      promotion({ id: 'q', endsAt: '2099-12-31T22:00:00Z', cancelledAt: '2026-12-26T08:00:00Z' }),
    ];
    const withStop = renderToStaticMarkup(
      <PromotionTable rows={rows} mayChange onStop={nothing} />,
    );
    expect(withStop).toMatch(/<button[^>]*>Stop</);
    const stopped = renderToStaticMarkup(
      <PromotionTable rows={rows.slice(1)} mayChange onStop={nothing} />,
    );
    expect(stopped).not.toMatch(/<button[^>]*>Stop</);
    expect(withStop).toContain('Water week');
    const look = renderToStaticMarkup(
      <PromotionTable rows={rows} mayChange={false} onStop={nothing} />,
    );
    expect(look).not.toMatch(/<button[^>]*>Stop</);
    const setup = renderToStaticMarkup(
      <PromotionSetup stationId="st" items={set.items} onCreate={async () => true} />,
    );
    expect(setup).toContain('Item to buy');
    expect(setup).toContain('Table water');
  });
});

describe('till notifications', () => {
  it('POS-11 NOT-03 a till notification opens the till on the Mart page, for someone who reads its tills', () => {
    expect(tillPage(true, 'st1', 't1')).toBe('/mart?station=st1&till=t1');
    expect(tillPage(false, 'st1', 't1')).toBeNull();
    expect(tillPage(true, null, 't1')).toBeNull();
  });
});
