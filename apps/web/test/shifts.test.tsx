import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { OverviewShiftDetail, ShiftApproval } from '@dip-ledger/contracts';
import { LimitsForm, limitsOf, varianceText } from '../components/shifts';
import {
  ShiftDetails,
  ShiftPhoneRow,
  emptyText,
  explainText,
  limitsText,
  minus,
  placeText,
  rowOfApproval,
  shiftRows,
  shiftState,
  sortRows,
  timeText,
  type ShiftRow,
} from '../components/shift-panel';
import { Difference, Mark } from '../components/ui';

/** A drawn mark read back as its character, so a test can read the words a person sees. */
const MARKS = ['▼', '▲', '✓', '●'].map((mark) => [
  renderToStaticMarkup(<Mark>{mark}</Mark>),
  `${mark} `,
]);
const withMarks = (html: string) =>
  MARKS.reduce((text, [svg, mark]) => text.split(svg!).join(mark), html);

const nothing = () => undefined;
const decide = async () => undefined;
const waiting = (more: Partial<ShiftApproval> = {}): ShiftApproval => ({
  shiftId: 's',
  stationId: 'st',
  stationName: 'Ikeja',
  attendantName: 'Musa Bello',
  tradingDay: '2026-12-19',
  pumps: ['Pump 2'],
  openedAt: '2026-12-19T05:00:00Z',
  closedAt: '2026-12-19T13:00:00Z',
  mode: 'per_transaction',
  band: 'manager',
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
const TODAY = '2026-12-22';
const html = (
  approval: ShiftApproval,
  { owner = false, detail = null }: { owner?: boolean; detail?: OverviewShiftDetail | null } = {},
) =>
  renderToStaticMarkup(
    <ShiftDetails
      row={rowOfApproval(approval)}
      detail={detail}
      owner={owner}
      tier2Kobo="1000000"
      today={TODAY}
      mayReport={false}
      onDecide={decide}
    />,
  );

const today = (more: Partial<ShiftRow>): ShiftRow => ({
  shiftId: 'x',
  stationId: 'st',
  stationName: 'Ikeja',
  attendantName: 'Kemi Adeyemi',
  pumps: ['Pump 1'],
  openedAt: '2026-12-22T05:05:00Z',
  closedAt: null,
  mode: 'per_transaction',
  status: 'open',
  salesKobo: '4500000',
  cardAlertKobo: null,
  cardAmounts: null,
  varianceKobo: null,
  tradingDay: TODAY,
  ...more,
});

describe('variance approvals', () => {
  it('SHF-10 nothing taken off reads ₦0.00, never −₦0.00', () => {
    expect(minus('0')).toBe('₦0.00');
    expect(minus('475000')).toBe('−₦4,750.00');
  });

  it('SHF-10 keeps the minus sign, ₦ and the figure on one line, the label wrapping instead (P1.4 walk)', () => {
    // The whole figure is one no-wrap span that never shrinks (globals.css, .line > .num).
    expect(html(waiting())).toContain('<span>Less transfer sales</span><span class="num">');
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.line > \.num \{\s*flex: none;\s*white-space: nowrap;/);
    expect(css).toMatch(/\.line > span:first-child \{\s*min-width: 0;/);
  });

  it('SHF-10 SHF-12 shows how the difference comes about and offers both decisions', () => {
    const page = html(waiting());
    expect(placeText(rowOfApproval(waiting()))).toBe('Ikeja, Pump 2');
    for (const text of [
      '₦95,000.00',
      '−₦4,750.00',
      '₦90,250.00',
      '₦85,250.00',
      '−₦5,000.00',
      'Short ₦5,000.00',
      'Count 1, 19 Dec, 2:00 pm by Musa Bello: ₦85,250.00 counted. Short ₦5,000.00.',
      'Waiting for a decision.',
      'Comment <span class="muted">(needed for both choices)</span>',
      'Approve difference',
      'Send back for recount',
    ])
      expect(page).toContain(text);
    // SHF-12: no decision without a comment.
    expect(page).toContain('required=""');
    expect(page).toContain('maxLength="300"');
    expect(page.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(emptyText('waiting', false)).toBe('No shift is waiting for approval.');
    expect(emptyText('waiting', true)).toBe('No shift matches. Change the filter or the name.');
  });

  it('BR-SHF-05 SHF-08 flags a late price-change reading and shows what pump tests left out', () => {
    const page = html(waiting({ latePriceReading: true, testedMilli: '19500' }));
    expect(page).toContain('Late price-change reading.');
    expect(page).toContain('Pump tests, left out of the sales');
    expect(page).toContain('19.5 L');
    expect(html(waiting())).not.toMatch(/Late price-change|Pump tests/);
  });

  it('SHF-12 keeps the first count and its rejection in view, and says who is next', () => {
    const [first] = waiting().declarations;
    const decision = {
      decision: 'reject' as const,
      comment: 'Count again',
      decidedAt: '2026-12-19T14:00:00Z',
      decidedByName: 'Tunde Ajayi',
    };
    const page = html(
      waiting({
        canDecide: false,
        waitingFor: 'owner',
        band: 'owner',
        declarations: [
          { ...first!, decision },
          { ...first!, id: 'e', varianceKobo: '0' },
        ],
      }),
    );
    expect(page).toContain('Sent back by Tunde Ajayi, 19 Dec, 3:00 pm: Count again');
    expect(page).toContain('Count 2');
    expect(page).toContain('No difference');
    expect(page).toContain('Above your ₦10,000 limit: an owner decides this one.');
    // Each count's own figures fold out when there are several (W026).
    expect(page).toContain('The figures of count 1');
    expect(page).not.toMatch(/<button(?![^>]*class="x")/);
  });

  it('EXP1-03 BR-SHF-13 a shift closed by an expense approved after the count shows the difference that stands', () => {
    // The walk of 30 Dec: short ₦25,000 at the close, ₦0.00 once the ₦25,000 expense was approved.
    const [first] = waiting().declarations;
    const after = {
      expectedCashKobo: '8525000',
      varianceKobo: '0',
      band: 'automatic',
      at: '2026-12-19T15:00:00Z',
    };
    const approval = waiting({ declarations: [{ ...first!, afterExpenses: after }] });
    const row = { ...rowOfApproval(approval), status: 'closed' as const };
    const page = withMarks(
      renderToStaticMarkup(
        <ShiftDetails
          row={row}
          detail={null}
          owner
          tier2Kobo="1000000"
          today={TODAY}
          mayReport={false}
          onDecide={decide}
        />,
      ),
    );
    // The first count is never edited: it still says short, with both differences below it.
    expect(page).toContain('Short ₦5,000.00');
    expect(page).toContain('Difference at the close');
    expect(page).toContain('Difference after expenses');
    // The heading, the sentence and the count line follow the difference after expenses.
    // The big figure, before the note that gives the difference at the close.
    const heading = page.slice(page.indexOf('shift-box'), page.indexOf('After expenses.'));
    expect(heading).toContain('No difference');
    expect(heading).not.toContain('Short');
    // Which figure is which is said in words: the heading is after expenses, the count line gives both.
    expect(page).toContain('After expenses. At the close: Short ₦5,000.00.');
    expect(page).toContain('counted. Short ₦5,000.00 at the close, no difference after expenses.');
    expect(page).not.toContain('Within the limit');
    expect(page).toContain(
      'Closed with no approval needed. An expense was decided after the count, so the difference after expenses is shown.',
    );
    expect(page).toContain(
      'No approval needed. An expense decided after the count changed the difference.',
    );
    // Nothing is short any more, so nothing is recorded as an uncharged shortage.
    expect(page).not.toContain('uncharged');
    // A shortage that still stands after expenses is still recorded as uncharged.
    const stillShort = waiting({
      declarations: [{ ...first!, afterExpenses: { ...after, varianceKobo: '-200000' } }],
    });
    expect(
      renderToStaticMarkup(
        <ShiftDetails
          row={{ ...rowOfApproval(stillShort), status: 'closed' }}
          detail={null}
          owner
          tier2Kobo="1000000"
          today={TODAY}
          mayReport={false}
          onDecide={decide}
        />,
      ),
    ).toContain('Attendant shortage, uncharged');
    // Without a later expense the texts are as before.
    expect(explainText({ row, approval, last: first, owner: true, tier2Kobo: null })).toBe(
      'Within the limit, so the shift closed by itself.',
    );
  });

  it('SHF-11 says who decides next in the chip and the sentence', () => {
    const row = (more: Partial<ShiftApproval>) => rowOfApproval(waiting(more));
    expect(shiftState(row({}), false).label).toBe('Waiting for you');
    expect(shiftState(row({}), true).label).toBe('Waiting for manager');
    expect(explainText({ row: row({}), approval: waiting(), owner: true, tier2Kobo: null })).toBe(
      'The station manager can approve this. You can too.',
    );
    expect(shiftState(row({ canDecide: false, waitingFor: 'someone_else' }), false).label).toBe(
      'Waiting for another manager',
    );
    expect(
      explainText({
        row: row({}),
        approval: waiting({ canDecide: false, waitingFor: 'someone_else' }),
        owner: false,
        tier2Kobo: null,
      }),
    ).toBe('You sold or counted this shift. Waiting for another manager or the owner to approve.');
    expect(shiftState(row({ canDecide: false, waitingFor: 'recount' }), false)).toMatchObject({
      label: 'Sent back for recount',
      tone: 'back',
    });
    expect(shiftState(today({}), false)).toMatchObject({ mark: '●', label: 'Open' });
    expect(shiftState(today({ status: 'closed' }), false)).toMatchObject({
      mark: '✓',
      label: 'Closed',
    });
  });

  it('SHF-11 lists waiting first, then sent back, open and closed, the largest shortage first', () => {
    const rows = sortRows(
      [
        today({ shiftId: 'closed', status: 'closed', varianceKobo: '0' }),
        today({ shiftId: 'open' }),
        rowOfApproval(
          waiting({
            shiftId: 'small',
            declarations: [{ ...waiting().declarations[0]!, varianceKobo: '-150000' }],
          }),
        ),
        rowOfApproval(waiting({ shiftId: 'big' })),
        rowOfApproval(waiting({ shiftId: 'back', canDecide: false, waitingFor: 'recount' })),
      ],
      false,
    );
    expect(rows.map((row) => row.shiftId)).toEqual(['big', 'small', 'back', 'open', 'closed']);
  });

  it('SHF-11 W024 shows today’s shifts and an earlier day’s that still waits, with its date', () => {
    const rows = shiftRows(
      {
        tradingDay: TODAY,
        today: true,
        stations: [],
        totals: null as never,
        figures: null as never,
        shifts: [today({})],
      },
      [waiting()],
    );
    expect(rows.map((row) => row.shiftId)).toEqual(['x', 's']);
    expect(timeText(rows[0]!, TODAY)).toBe('6:05 am to now');
    expect(timeText(rows[1]!, TODAY)).toBe('19 Dec, 6:00 am to 2:00 pm');
  });

  it('NFR-18 NFR-25 a shift on a phone has three lines: name and value, pump and time, status and difference', () => {
    const page = renderToStaticMarkup(
      <ShiftPhoneRow
        row={today({
          status: 'pending_approval',
          closedAt: '2026-12-22T13:11:00Z',
          varianceKobo: '-500000',
          approval: waiting(),
        })}
        owner={false}
        today={TODAY}
        onOpen={nothing}
      />,
    );
    expect(page).toContain('<b>Kemi Adeyemi</b>');
    expect(page).toContain('₦45,000.00');
    expect(page).toContain('Ikeja, Pump 1, 6:05 am to 2:11 pm');
    expect(page).toContain('Waiting for you');
    expect(withMarks(page)).toContain('▼ Short ₦5,000.00');
  });

  it('NFR-16 BR-SHF-07 a difference has its mark and words, and an uncounted shift is never ₦0.00', () => {
    const words = (kobo: string | null) =>
      withMarks(renderToStaticMarkup(<Difference varianceKobo={kobo} />)).replace(/<[^>]+>/g, '');
    expect(words('-500000')).toBe('▼ Short ₦5,000.00');
    expect(words('25000')).toBe('▲ Over ₦250.00');
    expect(words('0')).toBe('✓ No difference');
    expect(words(null)).toBe('Not counted yet');
  });

  it('NFR-16 NFR-25 ▼ ▲ ✓ ● are drawn, sized to the text and hidden from screen readers', () => {
    for (const mark of ['▼', '▲', '✓', '●']) {
      const html = renderToStaticMarkup(<Mark>{mark}</Mark>);
      expect(html).toMatch(
        /^<svg class="mark" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"/,
      );
      // No character: no font has to have it.
      expect(html.replace(/<[^>]+>/g, '')).toBe('');
    }
    expect(new Set(MARKS.map(([svg]) => svg)).size).toBe(4);
    // Any other mark is still text, hidden the same way.
    expect(renderToStaticMarkup(<Mark>↩</Mark>)).toBe('<span aria-hidden="true">↩ </span>');
  });

  it('RPT-01 SHF-14 an open shift shows its meters at opening, what it has rung up and a mismatch', () => {
    const row = today({});
    const page = renderToStaticMarkup(
      <ShiftDetails
        row={row}
        detail={{
          shift: row,
          report: null,
          open: {
            nozzles: [
              {
                nozzleId: 'n',
                label: 'Nozzle 1A',
                productName: 'PMS',
                unit: 'litre',
                openingMeter: '152330.5',
                soldMilli: '47368000',
                valueKobo: '4500000',
                priceKobo: '95000',
              },
            ],
            salesKobo: '4500000',
            cardKobo: '500000',
            transferKobo: '0',
            cashExpectedKobo: '4000000',
          },
          mismatches: [
            {
              nozzleId: 'n',
              label: 'Nozzle 1A',
              previousMeter: '152318',
              openingMeter: '152330.5',
              reason: 'pump_repaired',
              note: null,
            },
          ],
        }}
        owner={false}
        tier2Kobo="1000000"
        today={TODAY}
        mayReport
        onDecide={decide}
      />,
    );
    for (const text of [
      'Meters are read and cash is counted when the shift closes.',
      'Opening meter does not match',
      'Nozzle 1A closed at <span class="num">152,318.0</span> and opened at <span class="num">152,330.5</span>. Kemi’s reason: “The pump was repaired”.',
      'Nozzle 1A, PMS',
      '152,330.5</span> at opening',
      '47,368.0 L',
      'at <span class="num">₦950.00</span>',
      'Sales rung up so far',
      'Cash expected so far',
      '₦40,000.00',
    ])
      expect(page).toContain(text);
    // Nothing is counted yet, so no counts and no link to a report that does not exist.
    expect(page).not.toMatch(/Counts and decisions|Open the full shift report/);
  });

  it('SHF-13 RPT-01 a counted shift shows its report’s meters, each price once, and a link to the report', () => {
    const approval = waiting();
    const row = rowOfApproval(approval);
    const part = (priceKobo: string, estimated: boolean) => ({
      priceKobo,
      soldMilli: '30000',
      valueKobo: '0',
      estimated,
    });
    const page = renderToStaticMarkup(
      <ShiftDetails
        row={row}
        detail={{
          shift: row,
          open: null,
          mismatches: [],
          report: {
            shiftId: 's',
            attendantName: 'Musa Bello',
            attendantRole: 'pump_attendant',
            mode: 'per_transaction',
            status: 'pending_approval',
            openedAt: approval.openedAt,
            closedAt: approval.closedAt,
            card: null as never,
            priceCorrected: [],
            earlier: [],
            version: 1,
            latePriceReading: true,
            reopened: null,
            declarations: approval.declarations,
            nozzles: [
              {
                nozzleId: 'n',
                label: 'Nozzle 1A',
                productName: 'PMS',
                unit: 'litre',
                openingMeter: '1000',
                closingMeter: '1100',
                testedMilli: '10000',
                soldMilli: '90000',
                valueKobo: '8685025',
                prices: [part('95000', false), part('97550', true), part('95000', true)],
              },
            ],
          },
        }}
        owner={false}
        tier2Kobo="1000000"
        today={TODAY}
        mayReport
        onDecide={decide}
      />,
    );
    expect(page).toContain('1,000.0</span> to <span class="num">1,100.0');
    expect(page).toContain('90.0 L');
    expect(page.replace(/<[^>]+>/g, '')).toContain('at ₦950.00 and ₦975.50, split estimated');
    expect(page).toContain('10.0 L');
    expect(page).toContain('href="/shift-reports?station=st&amp;day=2026-12-19#shift-s"');
  });

  it('BR-SHF-07 names a shortage and a surplus', () => {
    expect(varianceText('-1')).toBe('Short by ₦0.01');
    expect(varianceText('123456')).toBe('Over by ₦1,234.56');
  });

  it('BR-SHF-08 takes the two limits in naira, in order, and says them in a sentence', () => {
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
    expect(form).toContain('Shifts that are already closed keep the limits they were closed with.');
    expect(limitsText('100000', '1000000')).toBe(
      'A difference up to ₦1,000 closes by itself. Above that and up to ₦10,000 the station manager approves it. Above ₦10,000 the owner does.',
    );
  });
});
