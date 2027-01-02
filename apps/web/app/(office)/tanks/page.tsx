'use client';

import '../../wet-stock.css';
import { Suspense, useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { tradingDayOf } from '@dip-ledger/domain';
import { PageHead } from '../../../components/PageHead';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { Card, Loading, LoadError } from '../../../components/ui';
import { Outcome, useData, useRefresh } from '../../../components/useData';
import { ReconciliationTable, TolerancesCard, TrendChart } from '../../../components/wet-stock';
import { can } from '../../../lib/session';
import { formatDay } from '../../../lib/time';
import { useViewOnly } from '../../../components/plan-access';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** WET-07 to WET-09, WET-12: a station's tanks on a trading day, their 30-day trend and the tolerances. */
export default function TanksPage() {
  // W150: without the permission, the back office shows its no-access state instead of this page.
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Tanks" />
          <Card>
            <Loading lines={6} label="Loading the tanks" />
          </Card>
        </>
      }
    >
      <Tanks />
    </Suspense>
  );
}

function Tanks() {
  const { me, stations: all, tradingDayStart } = useOffice();
  const stations = all.filter((each) => can(me, 'reports.station.view', each.id));
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const today = tradingDayStart ? tradingDayOf(new Date(), tradingDayStart) : '';
  const asked = params.get('station');
  const stationId = stations.find((each) => each.id === asked)?.id ?? stations[0]?.id ?? '';
  const day = DAY.test(params.get('day') ?? '') ? params.get('day')! : today;
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    const query = next.toString();
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  };
  return (
    <>
      <PageHead title="Tanks" />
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
            <span>Trading day</span>
            <input
              className="field"
              type="date"
              value={day}
              max={today || undefined}
              onChange={(event) => setParam('day', event.target.value)}
            />
          </label>
        </div>
      </div>
      {!stationId ? (
        <Card>
          <p className="muted">Add a station first: tanks belong to a station.</p>
        </Card>
      ) : !day ? (
        <Card>
          <Loading lines={4} label="Loading the trading day" />
        </Card>
      ) : (
        <Day
          key={`${stationId} ${day}`}
          stationId={stationId}
          day={day}
          setsTolerances={can(me, 'company.settings.manage')}
        />
      )}
    </>
  );
}

function Day({
  stationId,
  day,
  setsTolerances,
}: {
  stationId: string;
  day: string;
  setsTolerances: boolean;
}) {
  const viewOnly = useViewOnly();
  const load = useCallback(async () => {
    const [reconciliation, trend, tolerances] = await Promise.all([
      api.wetStock.reconciliation(stationId, day),
      api.wetStock.trend(stationId, day),
      setsTolerances ? api.wetStock.tolerances() : Promise.resolve(null),
    ]);
    return { reconciliation, trend, tolerances };
  }, [stationId, day, setsTolerances]);
  const { data, act, message, loadFailed, reload, refresh } = useData(load);
  // RPT-01: a day still open loads again in the background as shifts close and dips come in.
  useRefresh(refresh);
  return (
    <>
      <Outcome message={message} />
      <Card
        title={`Tanks on ${formatDay(day)}`}
        sub="Final once the closing dip is in and every shift of the day on the tank is closed. A reopened shift counts again."
      >
        {data ? (
          <ReconciliationTable day={data.reconciliation} />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The tanks could not be loaded.</LoadError>
        ) : (
          <Loading lines={4} label="Loading the tanks" />
        )}
      </Card>
      <Card
        title="Loss and gain, last 30 days"
        sub="Each day’s variance as a share of what the tank sold, against its tolerance."
      >
        {data ? (
          data.trend.tanks.length === 0 ? (
            <p className="muted empty">This station has no tanks yet.</p>
          ) : (
            data.trend.tanks.map((tank) => <TrendChart key={tank.tankId} tank={tank} />)
          )
        ) : loadFailed ? null : (
          <Loading lines={4} label="Loading the trend" />
        )}
      </Card>
      {data?.tolerances && !viewOnly ? (
        <TolerancesCard
          list={data.tolerances}
          tanks={data.reconciliation.tanks}
          onSave={(input) => act(() => api.wetStock.setTolerance(input), 'Tolerance saved.')}
        />
      ) : null}
    </>
  );
}
