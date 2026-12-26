import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ShiftSales } from '@dip-ledger/contracts';
import { SalesFigures, salesNote, SeeSales, voidText } from '../components/shift-sales';

const sales = (more: Partial<ShiftSales> = {}): ShiftSales => ({
  shift: {
    shiftId: 's',
    stationId: 'st',
    stationName: 'Ikeja',
    tradingDay: '2026-12-19',
    attendantName: 'Musa Bello',
    openedAt: '2026-12-19T05:00:00Z',
    closedAt: '2026-12-19T13:00:00Z',
    mode: 'per_transaction',
    status: 'closed',
  },
  soFar: false,
  rungUp: {
    rungUpKobo: '1900000',
    cashKobo: '950000',
    cardKobo: '950000',
    transferKobo: '0',
    count: 2,
    voidedCount: 1,
  },
  declared: null,
  metersKobo: '11447500',
  sales: [],
  nextOffset: null,
  ...more,
});

describe('SHF-15 a shift sales on the web', () => {
  it('SHF-15 shows the sales rung up beside the sales by the meters, and the voids left out', () => {
    const html = renderToStaticMarkup(<SalesFigures sales={sales()} />);
    expect(html).toContain('Sales rung up');
    expect(html).toContain('₦19,000.00');
    expect(html).toContain('Sales by the meters');
    expect(html).toContain('₦114,475.00');
    expect(salesNote(sales())).toBe('2 sales, and 1 voided (listed, left out of the sums).');
  });

  it('SHF-15 an open shift says the list is what has synced so far', () => {
    const open = sales({
      soFar: true,
      metersKobo: null,
      shift: { ...sales().shift, status: 'open', closedAt: null },
    });
    expect(salesNote(open)).toContain('what has synced from the station so far');
    expect(renderToStaticMarkup(<SalesFigures sales={open} />)).not.toContain(
      'Sales by the meters',
    );
  });

  it('SHF-15 a shift recorded as totals says single sales were not recorded and shows the totals by payment method', () => {
    const totals = sales({
      shift: { ...sales().shift, mode: 'totals' },
      rungUp: null,
      declared: { cashKobo: '6447500', cardKobo: '3000000', transferKobo: '2000000' },
    });
    expect(salesNote(totals)).toContain('single sales were not recorded');
    const html = renderToStaticMarkup(<SalesFigures sales={totals} />);
    expect(html).toContain('Cash counted');
    expect(html).toContain('₦30,000.00');
    expect(html).not.toContain('Sales rung up');
  });

  it('SHF-15 a voided sale says why, and the See sales button never prints', () => {
    expect(voidText({ reason: 'wrong_amount', note: 'Typed 10', at: '' })).toBe(
      'Voided: Wrong amount, Typed 10',
    );
    expect(voidText({ reason: 'not_dispensed', note: null, at: '' })).toBe(
      'Voided: Fuel was not dispensed',
    );
    const html = renderToStaticMarkup(<SeeSales shiftId="s" />);
    expect(html).toContain('See sales');
    expect(html).toContain('no-print');
  });
});
