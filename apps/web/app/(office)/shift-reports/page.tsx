'use client';

import { PageHead } from '../../../components/PageHead';
import { useCallback, useEffect, useState } from 'react';
import { tradingDayOf } from '@dip-ledger/domain';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import {
  correctionInput,
  DayReport,
  PrintHeader,
  terminalKobo,
} from '../../../components/shift-reports';
import { errorText, Outcome, useData } from '../../../components/useData';
import { ApiError, type Station } from '../../../lib/api';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** SHF-13, SHF-15, SHF-17: a station's shift reports for one trading day, and its card terminals' totals. */
export default function ShiftReportsPage() {
  const [stations, setStations] = useState<Station[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [stationId, setStationId] = useState('');
  const [tradingDay, setTradingDay] = useState('');
  useEffect(() => {
    Promise.all([api.stations(), api.settings()]).then(
      ([list, settings]) => {
        // W040: a link from Shifts or Home opens at its station and day (?station=, ?day=, #shift-<id>).
        const asked = new URLSearchParams(window.location.search);
        const stationAsked = list.find((each) => each.id === asked.get('station'));
        const dayAsked = asked.get('day') ?? '';
        setStations(list);
        setStationId(stationAsked?.id ?? list[0]?.id ?? '');
        setTradingDay(
          DAY.test(dayAsked) ? dayAsked : tradingDayOf(new Date(), settings.tradingDayStart),
        );
      },
      (error: unknown) => setProblem(errorText(error)),
    );
  }, []);
  const station = stations?.find((each) => each.id === stationId);
  return (
    <>
      <PageHead title="Shift reports" />
      {problem ? <p className="error">{problem}</p> : null}
      {stations ? (
        <div className="filters no-print">
          <label>
            Station
            <select value={stationId} onChange={(event) => setStationId(event.target.value)}>
              {stations.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Trading day
            <input
              type="date"
              value={tradingDay}
              onChange={(event) => setTradingDay(event.target.value)}
            />
          </label>
          <button type="button" onClick={() => window.print()}>
            Print or save as PDF
          </button>
        </div>
      ) : problem ? null : (
        <p>Loading…</p>
      )}
      {station && tradingDay ? (
        // A new station or day starts afresh, so a report never shows under another day's name.
        <Day key={`${stationId} ${tradingDay}`} station={station} tradingDay={tradingDay} />
      ) : null}
    </>
  );
}

function Day({ station, tradingDay }: { station: Station; tradingDay: string }) {
  const load = useCallback(
    () =>
      api.shiftReports(station.id, tradingDay).catch((error: unknown) => {
        // ROLE-02: a storekeeper's reports are of stock only.
        if (error instanceof ApiError && error.status === 404)
          throw new Error('Your role does not include this station’s shift reports.');
        throw error;
      }),
    [station.id, tradingDay],
  );
  const { data, act, message } = useData(load);
  const { me } = useOffice();
  const loaded = data !== null;
  // W040: once the day has loaded, the shift the link names comes into view.
  useEffect(() => {
    if (!loaded || !window.location.hash.startsWith('#shift-')) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [loaded]);
  const business = me.businesses.find((each) => each.id === me.activeTenantId);
  return (
    <>
      <p className="no-print">
        <strong>
          {station.name}, {tradingDay}
        </strong>
      </p>
      <Outcome message={message} />
      {data ? (
        <DayReport
          day={data}
          printHeader={
            <PrintHeader
              businessName={business?.name ?? ''}
              stationName={station.name}
              tradingDay={tradingDay}
            />
          }
          onEnter={(shiftId, label, total) =>
            act(
              async () =>
                api.enterTerminalTotal({
                  stationId: station.id,
                  shiftId,
                  tradingDay,
                  label,
                  totalKobo: terminalKobo(total),
                }),
              `Total of ${label} saved.`,
            )
          }
          corrections={{
            onReopen: (shiftId, reason) =>
              act(() => api.reopenShift(shiftId, reason), 'Shift reopened. Now correct it.'),
            onCorrect: (shiftId, typed) =>
              act(
                async () => api.correctShift(shiftId, correctionInput(typed)),
                'Correction saved.',
              ),
          }}
        />
      ) : message ? null : (
        <p>Loading…</p>
      )}
    </>
  );
}
