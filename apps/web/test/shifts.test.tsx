import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ShiftApproval } from '@dip-ledger/contracts';
import { ApprovalList, LimitsForm, limitsOf, varianceText } from '../components/shifts';

const nothing = () => undefined;
const waiting = (more: Partial<ShiftApproval> = {}): ShiftApproval => ({
  shiftId: 's',
  stationId: 'st',
  stationName: 'Ikeja',
  attendantName: 'Musa Bello',
  openedAt: '2026-12-19T05:00:00Z',
  closedAt: '2026-12-19T13:00:00Z',
  mode: 'per_transaction',
  canDecide: true,
  waitingFor: 'decision',
  latePriceReading: false,
  testedMilli: '0',
  declarations: [
    {
      id: 'd',
      expectedSalesKobo: '9500000',
      cardKobo: '475000',
      transferKobo: '0',
      expectedCashKobo: '9025000',
      declaredCashKobo: '8525000',
      varianceKobo: '-500000',
      declaredAt: '2026-12-19T13:00:00Z',
      declaredByName: 'Musa Bello',
      decision: null,
    },
  ],
  ...more,
});
const html = (approvals: ShiftApproval[]) =>
  renderToStaticMarkup(<ApprovalList approvals={approvals} onDecide={nothing} />);

describe('variance approvals', () => {
  it('SHF-10 SHF-12 shows how the difference comes about and offers both decisions', () => {
    const page = html([waiting()]);
    for (const text of [
      'Musa Bello, Ikeja',
      '₦95,000.00',
      '₦90,250.00',
      '₦85,250.00',
      'Short by ₦5,000.00',
      'Send back for a recount',
    ])
      expect(page).toContain(text);
    // SHF-12: no decision without a comment.
    expect(page).toContain('required=""');
    expect(page.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(html([])).toContain('No shift is waiting for approval.');
  });

  it('BR-SHF-05 SHF-08 flags a late price-change reading and shows what pump tests left out', () => {
    const page = html([waiting({ latePriceReading: true, testedMilli: '19500' })]);
    expect(page).toContain('Late price-change reading.');
    expect(page).toContain('left out of the sales: 19.5 l');
    expect(html([waiting()])).not.toMatch(/Late price-change|Pump tests/);
  });

  it('SHF-12 keeps the first count and its rejection in view, and says who is next', () => {
    const [first] = waiting().declarations;
    const decision = {
      decision: 'reject' as const,
      comment: 'Count again',
      decidedAt: '2026-12-19T14:00:00Z',
      decidedByName: 'Tunde Ajayi',
    };
    const page = html([
      waiting({
        canDecide: false,
        waitingFor: 'owner',
        declarations: [
          { ...first!, decision },
          { ...first!, id: 'e', varianceKobo: '0' },
        ],
      }),
    ]);
    expect(page).toContain('Count again');
    expect(page).toContain('by Tunde Ajayi, 19 Dec 2026, 3:00 pm');
    expect(page).toContain('No difference');
    expect(page).toContain('an owner must decide it');
    expect(page).not.toContain('<button');
  });

  it('BR-SHF-07 names a shortage and a surplus', () => {
    expect(varianceText('-1')).toBe('Short by ₦0.01');
    expect(varianceText('123456')).toBe('Over by ₦1,234.56');
  });

  it('BR-SHF-08 takes the two limits in naira, in order', () => {
    expect(limitsOf('1,000', '10000.50')).toEqual({
      varianceTier1Kobo: '100000',
      varianceTier2Kobo: '1000050',
    });
    expect(() => limitsOf('1000', '999')).toThrow('can’t be below');
    expect(() => limitsOf('1.234', '5')).toThrow('in naira');
    const form = renderToStaticMarkup(
      <LimitsForm
        limits={{ varianceTier1Kobo: '100000', varianceTier2Kobo: '1000000' }}
        onSave={nothing}
      />,
    );
    expect(form).toContain('value="1,000.00"');
    expect(form).toContain('value="10,000.00"');
  });
});
