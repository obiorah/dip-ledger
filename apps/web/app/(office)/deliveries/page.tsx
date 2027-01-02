'use client';

import '../../wet-stock.css';
import { Suspense, useCallback, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { daysEndingOn, tradingDayOf } from '@dip-ledger/domain';
import { PageHead } from '../../../components/PageHead';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { Card, Loading, LoadError } from '../../../components/ui';
import { Outcome, useData, useRefresh } from '../../../components/useData';
import { COST_MISSING, CostFilter } from '../../../components/CostFilter';
import { DeliveryCard, DeliveryTable } from '../../../components/wet-stock';
import { can } from '../../../lib/session';
import { useViewOnly } from '../../../components/plan-access';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The days the list opens with. */
const OPENING_DAYS = 14;

/** WET-03 to WET-06, WET-11: a station's deliveries, their claims and costs. */
export default function DeliveriesPage() {
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Deliveries" />
          <Card>
            <Loading lines={6} label="Loading the deliveries" />
          </Card>
        </>
      }
    >
      <Deliveries />
    </Suspense>
  );
}

function Deliveries() {
  const { me, stations: all, tradingDayStart } = useOffice();
  const stations = all.filter((each) => can(me, 'reports.station.view', each.id));
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const today = tradingDayStart ? tradingDayOf(new Date(), tradingDayStart) : '';
  const asked = params.get('station');
  const stationId = stations.find((each) => each.id === asked)?.id ?? stations[0]?.id ?? '';
  const to = DAY.test(params.get('to') ?? '') ? params.get('to')! : today;
  const from = DAY.test(params.get('from') ?? '')
    ? params.get('from')!
    : to
      ? daysEndingOn(to, OPENING_DAYS)[0]!
      : '';
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    const query = next.toString();
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  };
  return (
    <>
      <PageHead title="Deliveries" />
      <div className="head filters no-print">
        <div className="actions">
          {stations.length > 1 ? (
            <label className="filter-field">
              <span>Station</span>
              <select
                className="field"
                value={stationId}
                onChange={(event) => setParam('station', event.target.value)}
              >
                {stations.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="filter-field">
            <span>From</span>
            <input
              className="field"
              type="date"
              value={from}
              onChange={(event) => setParam('from', event.target.value)}
            />
          </label>
          <label className="filter-field">
            <span>To</span>
            <input
              className="field"
              type="date"
              value={to}
              onChange={(event) => setParam('to', event.target.value)}
            />
          </label>
          {stationId && can(me, 'supplier.manage', stationId) ? (
            <CostFilter value={params.get('cost')} onChange={(value) => setParam('cost', value)} />
          ) : null}
        </div>
      </div>
      {!stationId ? (
        <Card>
          <p className="muted">Add a station first: deliveries go into a station’s tanks.</p>
        </Card>
      ) : !from || !to ? (
        <Card>
          <Loading lines={4} label="Loading the trading day" />
        </Card>
      ) : from > to ? (
        <Card>
          <p className="muted">The range ends before it starts. Choose a later To day.</p>
        </Card>
      ) : (
        <List
          key={`${stationId} ${from} ${to}`}
          stationId={stationId}
          from={from}
          to={to}
          costMissing={params.get('cost') === COST_MISSING}
          mayManage={can(me, 'supplier.manage', stationId)}
        />
      )}
    </>
  );
}

function List({
  stationId,
  from,
  to,
  costMissing,
  mayManage,
}: {
  stationId: string;
  from: string;
  to: string;
  /** Only the deliveries with no cost. */
  costMissing: boolean;
  mayManage: boolean;
}) {
  const viewOnly = useViewOnly();
  const load = useCallback(
    () => api.wetStock.deliveries(stationId, from, to),
    [stationId, from, to],
  );
  const { data, act, message, loadFailed, reload, refresh } = useData(load);
  useRefresh(refresh);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = data?.deliveries.find((each) => each.id === openId) ?? null;
  const shown =
    costMissing && data?.seesCosts
      ? data.deliveries.filter((each) => each.cost?.costMissing)
      : (data?.deliveries ?? []);
  // A manager without costs has nothing to manage but an open claim.
  const manages =
    mayManage && data
      ? (delivery: { id: string; claim: { status: string } | null }) =>
          data.seesCosts || delivery.claim?.status === 'open'
      : () => false;
  return (
    <>
      <Outcome message={message} />
      <Card title="Deliveries">
        {data ? (
          <DeliveryTable
            deliveries={shown}
            empty={
              costMissing && data.seesCosts
                ? 'No delivery in these days is without a cost.'
                : undefined
            }
            seesCosts={data.seesCosts}
            onManage={data.deliveries.some(manages) ? (delivery) => setOpenId(delivery.id) : null}
            selected={openId}
          />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The deliveries could not be loaded.</LoadError>
        ) : (
          <Loading lines={5} label="Loading the deliveries" />
        )}
      </Card>
      {open && data ? (
        <DeliveryCard
          key={open.id}
          delivery={open}
          seesCosts={data.seesCosts}
          mayManage={mayManage && !viewOnly}
          onClose={() => setOpenId(null)}
          onCost={(input) => act(() => api.wetStock.enterCost(open.id, input), 'Cost saved.')}
          onClaim={(claimId, input) =>
            act(() => api.wetStock.decideClaim(claimId, input), 'Claim closed.')
          }
        />
      ) : null}
    </>
  );
}
