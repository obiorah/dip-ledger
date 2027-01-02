'use client';

import { PageHead } from '../../../components/PageHead';
import { useCallback, useEffect, useState } from 'react';
import { tradingDayOf } from '@dip-ledger/domain';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import {
  askedReport,
  correctionInput,
  DayReport,
  PrintHeader,
  reportAddress,
  terminalKobo,
} from '../../../components/shift-reports';
import { errorText, Outcome, useData } from '../../../components/useData';
import { ApiError, type Station } from '../../../lib/api';
import { storeTerminalPhoto } from '../../../lib/photo';
import { formatDay } from '../../../lib/time';
import { Card, ErrorNote, Loading } from '../../../components/ui';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** SHF-13, SHF-15, SHF-17: a station's shift reports for one trading day, and its card terminals' totals. */
export default function ShiftReportsPage() {
  const [stations, setStations] = useState<Station[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [stationId, setStationId] = useState('');
  const [tradingDay, setTradingDay] = useState('');
  useEffect(() => {
    Promise.all([api.stations(), api.settings()]).then(
      ([list, settings]) => {
        // W040: a link from Shifts or Home opens at its station and day (?station=, ?day=, #shift-<id>).
        const asked = askedReport(
          window.location.search,
          list.map((each) => each.id),
          tradingDayOf(new Date(), settings.tradingDays),
        );
        setStations(list);
        setLogoUrl(settings.logoUrl);
        setStationId(asked.stationId);
        setTradingDay(asked.tradingDay);
      },
      (error: unknown) => setProblem(errorText(error)),
    );
  }, []);
  const station = stations?.find((each) => each.id === stationId);
  // W040: the address follows the station and day picked, so a reload or a shared link opens the same report.
  useEffect(() => {
    if (!stationId || !DAY.test(tradingDay)) return;
    window.history.replaceState(
      window.history.state,
      '',
      reportAddress(window.location.href, stationId, tradingDay),
    );
  }, [stationId, tradingDay]);
  return (
    <>
      <PageHead
        title="Shift reports"
        actions={
          stations ? (
            <button type="button" className="btn alt" onClick={() => window.print()}>
              Print or save as PDF
            </button>
          ) : null
        }
      />
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      {stations ? (
        <div className="head filters no-print">
          <div className="actions">
            <label className="filter-field">
              <span>Station</span>
              <select
                className="field"
                value={stationId}
                onChange={(event) => setStationId(event.target.value)}
              >
                {stations.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              <span>Trading day</span>
              <input
                className="field"
                type="date"
                value={tradingDay}
                onChange={(event) => setTradingDay(event.target.value)}
              />
            </label>
          </div>
        </div>
      ) : problem ? null : (
        <Card>
          <Loading lines={4} label="Loading the stations" />
        </Card>
      )}
      {station && tradingDay ? (
        // A new station or day starts afresh, so a report never shows under another day's name.
        <Day
          key={`${stationId} ${tradingDay}`}
          station={station}
          tradingDay={tradingDay}
          logoUrl={logoUrl}
        />
      ) : null}
    </>
  );
}

function Day({
  station,
  tradingDay,
  logoUrl,
}: {
  station: Station;
  tradingDay: string;
  logoUrl: string | null;
}) {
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
  const { data, act, fail, message } = useData(load);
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
      <Outcome message={message} />
      {data ? (
        <DayReport
          day={data}
          dayName={`${station.name}, ${DAY.test(tradingDay) ? formatDay(tradingDay) : tradingDay}`}
          printHeader={
            <PrintHeader
              businessName={business?.name ?? ''}
              stationName={station.name}
              tradingDay={tradingDay}
              logoUrl={logoUrl}
            />
          }
          onEnter={async (shiftId, label, total, photo, reason) => {
            // NFR-22: the total is saved first; a photo that cannot be kept never undoes it.
            let photoProblem: string | null = null;
            const saved = await act(
              async () => {
                const entered = await api.enterTerminalTotal({
                  stationId: station.id,
                  shiftId,
                  tradingDay,
                  label,
                  totalKobo: terminalKobo(total),
                  reason,
                });
                if (!photo) return;
                try {
                  if (!entered) throw new Error('This server cannot keep photos yet.');
                  await storeTerminalPhoto(api, entered.id, photo);
                } catch (failure) {
                  photoProblem = errorText(failure);
                }
              },
              photo ? `Total of ${label} and its photo saved.` : `Total of ${label} saved.`,
            );
            if (saved && photoProblem)
              fail(
                new Error(`Total of ${label} saved, but its photo was not kept: ${photoProblem}`),
              );
            return saved;
          }}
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
        <Card>
          <Loading lines={6} label="Loading the shift reports" />
        </Card>
      )}
    </>
  );
}
