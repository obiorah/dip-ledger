import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ReportDocument, ReportListItem } from '@dip-ledger/contracts';
import { ReportTable } from '../components/reports';
import {
  askedReport,
  cellText,
  exportHint,
  exportStateText,
  oneStationDay,
  periodProblem,
  periodText,
  reportGroups,
} from '../lib/reports';
import { filenameOf, reportQuery, reportsApi } from '../lib/reports-api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const IKEJA = uuid(1);
const LEKKI = uuid(2);

const report = (more: Partial<ReportDocument> = {}): ReportDocument => ({
  key: 'payment-mix',
  title: 'Payment mix',
  businessName: 'Ade Oil',
  stationName: 'Ikeja',
  stationId: IKEJA,
  from: '2027-01-04',
  to: '2027-01-05',
  asAt: '2027-01-05T14:30:00Z',
  columns: [
    { key: 'day', label: 'Day', type: 'day' },
    { key: 'cash', label: 'Cash', type: 'naira' },
    { key: 'cashShare', label: 'Cash share', type: 'share' },
  ],
  rows: [
    { day: '2027-01-04', cash: '123456789', cashShare: '4250' },
    { day: '2027-01-05', cash: null, cashShare: null },
  ],
  totals: { cash: '123456789', cashShare: '4250' },
  notes: ['Not final: 1 shift open.', 'Forecourt sales only.'],
  ...more,
});

describe('Reports (P1.7)', () => {
  it('RPT-14 groups the list under its headings in the order the API gives', () => {
    const item = (key: string, group: string): ReportListItem => ({
      key,
      title: key,
      description: '',
      group,
      kind: 'cash',
    });
    expect(
      reportGroups([item('a', 'Sales and cash'), item('b', 'Stock'), item('c', 'Sales and cash')]),
    ).toEqual([
      {
        group: 'Sales and cash',
        reports: [item('a', 'Sales and cash'), item('c', 'Sales and cash')],
      },
      { group: 'Stock', reports: [item('b', 'Stock')] },
    ]);
  });

  it('RPT-14 reads the station and days from the address, with today and every station by default', () => {
    const none = new URLSearchParams();
    expect(askedReport(none, [IKEJA, LEKKI], '2027-01-05')).toEqual({
      stationId: '',
      from: '2027-01-05',
      to: '2027-01-05',
      span: 'day',
    });
    // Someone with one station gets it; a station the person does not have is left out.
    expect(askedReport(none, [IKEJA], '2027-01-05').stationId).toBe(IKEJA);
    const asked = new URLSearchParams({ station: uuid(9), from: '2027-01-01', to: '2027-01-04' });
    expect(askedReport(asked, [IKEJA, LEKKI], '2027-01-05')).toEqual({
      stationId: '',
      from: '2027-01-01',
      to: '2027-01-04',
      span: 'period',
    });
  });

  it('RPT-14 says why days cannot be asked for', () => {
    expect(periodProblem('2027-01-01', '2027-01-05', '2027-01-05')).toBeNull();
    expect(periodProblem('2027-01-06', '2027-01-05', '2027-01-05')).toMatch(/after the last/);
    expect(periodProblem('2027-01-05', '2027-01-06', '2027-01-05')).toMatch(/after today/);
    expect(periodProblem('2026-09-01', '2027-01-05', '2027-01-05')).toMatch(/92 days or fewer/);
  });

  it('NFR-15 shows a cell with the same words as the PDF: "Not recorded", never 0', () => {
    const [day, cash, share] = report().columns;
    expect(cellText(cash!, '123456789')).toContain('1,234,567.89');
    expect(cellText(cash!, null)).toBe('Not recorded');
    expect(cellText(share!, '4250')).toBe('42.50%');
    expect(cellText(day!, '2027-01-05')).toMatch(/5 Jan/);
    expect(periodText('2027-01-05', '2027-01-05')).not.toMatch(/ to /);
  });

  it('RPT-07 draws the table with "Not final" on top, the totals and the notes', () => {
    const html = renderToStaticMarkup(<ReportTable report={report()} />);
    expect(html.indexOf('Not final: 1 shift open.')).toBeLessThan(html.indexOf('<table'));
    expect(html).toContain('Not recorded');
    expect(html).toContain('<tfoot>');
    expect(html).toContain('Forecourt sales only.');
  });

  it('RPT-03 draws each table of a report under its heading, with "Not final" above them all', () => {
    const [day, cash] = report().columns;
    const table = { columns: [day!, cash!], rows: [], totals: null, empty: 'No shift.' };
    const html = renderToStaticMarkup(
      <ReportTable
        report={report({
          columns: [],
          rows: [],
          totals: null,
          sections: [
            { ...table, title: 'Shifts' },
            { ...table, title: 'Cash to lodge', rows: [{ day: '2027-01-05', cash: '100' }] },
          ],
        })}
      />,
    );
    const at = ['Not final: 1 shift open.', 'Shifts', 'No shift.', 'Cash to lodge'].map((text) =>
      html.indexOf(text),
    );
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html).toContain('Forecourt sales only.');
  });

  it('RPT-04 draws the period’s loss and gain chart of each tank', () => {
    const tank = (tankId: string, tankName: string, varianceMilli: string) => ({
      tankId,
      tankName,
      productName: 'PMS',
      unit: 'litre',
      toleranceBp: 50,
      days: [
        {
          tradingDay: '2027-01-04',
          varianceMilli,
          varianceBp: '-788',
          status: 'loss' as const,
          final: true,
        },
      ],
    });
    const trends = [tank('t1', 'Tank 1', '-9500'), tank('t2', 'Tank 2', '-4000')];
    const html = renderToStaticMarkup(<ReportTable report={report({ trends })} />);
    expect(html).toContain('Loss and gain by day');
    expect(html.match(/<svg/g)).toHaveLength(2);
    expect(html).toContain('4 January 2027: −9.5 L, −7.88%, Loss beyond limit');
    expect(html).toContain('4 January 2027: −4.0 L, −7.88%, Loss beyond limit');
    expect(renderToStaticMarkup(<ReportTable report={report()} />)).not.toContain('Loss and gain');
  });

  it('RPT-05 warns above the table of sales with no cost, with links to where the cost is missing', () => {
    const html = renderToStaticMarkup(
      <ReportTable
        report={report({
          warnings: [
            {
              text: 'Cost missing: 49.45% of sales have no cost.',
              links: [
                {
                  label: 'Deliveries with no cost at Ikeja',
                  path: `/deliveries?station=${IKEJA}&cost=missing`,
                },
              ],
            },
          ],
        })}
      />,
    );
    const at = (text: string) => html.indexOf(text);
    expect(at('Not final')).toBeLessThan(at('49.45% of sales'));
    expect(at('49.45% of sales')).toBeLessThan(at('<table'));
    expect(at('Deliveries with no cost at Ikeja')).toBeLessThan(at('<table'));
    expect(html).toContain(`href="/deliveries?station=${IKEJA}&amp;cost=missing"`);
  });

  it('RPT-08 a report says in its own words why it is empty', () => {
    const empty = 'Every item was sold in this period.';
    const html = renderToStaticMarkup(
      <ReportTable report={report({ rows: [], totals: null, empty })} />,
    );
    expect(html).toContain(empty);
    expect(html).not.toContain('Nothing was recorded');
  });

  it('RPT-03 a report of one station and one day takes the first station and the last day', () => {
    const asked = { stationId: '', from: '2027-01-01', to: '2027-01-05' };
    expect(oneStationDay(asked, [IKEJA, LEKKI])).toEqual({
      stationId: IKEJA,
      from: '2027-01-05',
      to: '2027-01-05',
    });
    expect(oneStationDay({ ...asked, stationId: LEKKI }, [IKEJA, LEKKI]).stationId).toBe(LEKKI);
  });

  it('RPT-07 says nothing was recorded instead of an empty table', () => {
    const html = renderToStaticMarkup(<ReportTable report={report({ rows: [], totals: null })} />);
    expect(html).toContain('Nothing was recorded for these days.');
  });

  it('RPT-12 asks for a station before exporting every station without company export', () => {
    expect(exportHint('', false)).toBe('Choose a station to export.');
    expect(exportHint('', true)).toBeNull();
    expect(exportHint(IKEJA, false)).toBeNull();
  });

  it('RPT-12 asks the API for the file and keeps the name it gives', async () => {
    const call = vi.fn(
      async () =>
        new Response('PK', {
          headers: {
            'content-disposition': 'attachment; filename="payment-mix-ikeja-2027-01-05.xlsx"',
          },
        }),
    );
    const api = reportsApi(vi.fn(), call);
    const asked = { stationId: IKEJA, from: '2027-01-05', to: '2027-01-05' };
    const saved = await api.export('payment-mix', asked, 'xlsx');
    expect(call).toHaveBeenCalledWith(
      'GET',
      `/reports/payment-mix/export?stationId=${IKEJA}&from=2027-01-05&to=2027-01-05&format=xlsx`,
    );
    expect(saved.name).toBe('payment-mix-ikeja-2027-01-05.xlsx');
    expect(reportQuery({ ...asked, stationId: '' })).toBe('from=2027-01-05&to=2027-01-05');
    expect(filenameOf(null, 'x.pdf')).toBe('x.pdf');
  });
});

describe('RPT-12 the page of a big export', () => {
  it('RPT-12 says how far the file is and when it is deleted', () => {
    const text = (status: 'pending' | 'ready' | 'failed' | 'expired') =>
      exportStateText({ status, expiresAt: '2027-01-08T17:00:00Z' });
    expect(text('pending')).toContain('being made');
    expect(text('ready')).toBe('The file is ready. It is deleted on 8 Jan 2027, 6:00 pm.');
    expect(text('failed')).toContain('export it again');
    expect(text('expired')).toContain('deleted after 7 days');
  });
});
