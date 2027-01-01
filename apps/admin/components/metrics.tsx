'use client';

// ADM-07: how Dip Ledger is doing, month by month.
import type { PlatformMetrics } from '@dip-ledger/contracts';
import { api } from '../lib/api';
import { monthText, naira, percent } from '../lib/text';
import { Card, Facts, Problem, Table, useLoad } from './ui';

export function Metrics() {
  const { data, error } = useLoad(api.metrics);
  return (
    <>
      <h1>Metrics</h1>
      {error ? <Problem>{error}</Problem> : null}
      {data ? <MetricsView data={data} /> : error ? null : <p className="muted">Loading</p>}
    </>
  );
}

const rate = (bp: number | null, part: string) => (bp === null ? '–' : `${percent(bp)} (${part})`);

export function MetricsView({ data: { months } }: { data: PlatformMetrics }) {
  const now = months[0]!;
  return (
    <>
      <Card title="Now">
        <Facts
          items={[
            [
              'MRR, without VAT',
              <span key="mrr" className="num">
                {naira(now.mrrKobo)}
              </span>,
            ],
            ['Paying businesses', now.payingBusinesses],
            ['Active businesses', now.activeBusinesses],
            ['Active stations', now.activeStations],
          ]}
        />
      </Card>
      <Card title="By month">
        <Table
          caption="Metrics by month"
          empty=""
          rows={months}
          rowKey={(row) => row.month}
          columns={[
            {
              label: 'Month',
              cell: (row) => `${monthText(row.month)}${row.running ? ', so far' : ''}`,
            },
            { label: 'MRR', cell: (row) => naira(row.mrrKobo), figure: true },
            { label: 'Paying', cell: (row) => row.payingBusinesses, figure: true },
            { label: 'Active', cell: (row) => row.activeBusinesses, figure: true },
            { label: 'Stations', cell: (row) => row.activeStations, figure: true },
            {
              label: 'Trials converted',
              cell: (row) => rate(row.conversionBp, `${row.trialsConverted} of ${row.trialsEnded}`),
              figure: true,
            },
            {
              label: 'Businesses lost',
              cell: (row) => rate(row.logoChurnBp, String(row.lostBusinesses)),
              figure: true,
            },
            {
              label: 'Revenue lost',
              cell: (row) => rate(row.revenueChurnBp, naira(row.lostKobo)),
              figure: true,
            },
          ]}
        />
      </Card>
      <Card title="How it is counted">
        <ul>
          <li>
            MRR is what paid periods bring in a month, after discounts and coupons. A year counts
            for a twelfth in each month. Figures stand at the end of the month.
          </li>
          <li>
            A business that misses a renewal still counts as paying for 7 days. After that it is
            lost, in the month in which those days end.
          </li>
          <li>A plan paid for during the trial counts from the day the trial ends.</li>
          <li>Active: paying or on trial, and not suspended. Archived stations are left out.</li>
          <li>
            Trials count in the month they end, and as paying once the business has paid for any
            plan, also later.
          </li>
          <li>
            Lost in per cent is of those that paid when the month began. Lost revenue also counts
            businesses that stayed and pay less.
          </li>
        </ul>
      </Card>
    </>
  );
}
