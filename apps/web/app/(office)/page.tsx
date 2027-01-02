'use client';

import '../wet-stock.css';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { tradingDayOf } from '@dip-ledger/domain';
import { useOffice } from '../../components/BackOffice';
import {
  homeTitle,
  NeedsCard,
  NOTHING_FOR_YOU,
  PaidCard,
  TodayFigures,
} from '../../components/home';
import { needsOf, unseenOf } from '../../components/needs';
import {
  narrowOverview,
  pickedStation,
  StationPicker,
  StationsToday,
} from '../../components/stations-today';
import {
  DayPicker,
  pickedDay,
  RestOfDay,
  SalesByDay,
  ShortThisWeek,
} from '../../components/dashboard';
import { NumbersAsk } from '../../components/numbers';
import { PageHead } from '../../components/PageHead';
import { SetupChecklist } from '../../components/setup-checklist';
import {
  homeRows,
  shiftColumns,
  shiftRows,
  ShiftPanel,
  ShiftPhoneRow,
  type ShiftRow,
} from '../../components/shift-panel';
import { Card, DataTable, Loading, LoadError, Toast } from '../../components/ui';
import { useOpenShift, useShiftParam } from '../../components/useShiftParam';
import { TanksCard } from '../../components/tanks-today';
import { useLiveRefresh } from '../../components/useLiveRefresh';
import { usePastDay, useToday, useTrend } from '../../components/useToday';
import { can, PAGES } from '../../lib/session';
import { formatShortDay } from '../../lib/time';
import { usePlanAccess } from '../../components/plan-access';

/** RPT-01, RPT-14, NOT-01 (web redesign parts A and B, README section 7): what needs the person, and the day. */
export default function HomePage() {
  const { me, stations } = useOffice();
  const title = homeTitle(stations);
  if (!PAGES.some((page) => can(me, page.permission))) {
    return (
      <>
        <PageHead title="Home" />
        <Card>
          <p>{NOTHING_FOR_YOU}</p>
        </Card>
      </>
    );
  }
  return (
    <Suspense
      fallback={
        <>
          <PageHead title={title} />
          <Card>
            <Loading lines={4} label="Loading today" />
          </Card>
        </>
      }
    >
      <Today title={title} />
    </Suspense>
  );
}

function Today({ title }: { title: string }) {
  const { me, stations, inbox, tradingDayStart, reloadWaiting, openNotifications, markSeen } =
    useOffice();
  const { data, loadFailed, reload, refresh } = useToday(me, null);
  useLiveRefresh(refresh);
  const { shiftId, close } = useShiftParam();
  const openShift = useOpenShift();
  const [pending, setPending] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; seq: number } | null>(null);

  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const several = stations.length > 1;
  // RPT-14: All stations, or one, kept in the address; Needs you stays for all of them.
  const station = several ? pickedStation(params.get('station'), stations) : null;
  const pick = (name: 'station' | 'day', value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    const query = next.toString();
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  };
  const pickedName = stations.find((each) => each.id === station)?.name ?? null;
  const owner = can(me, 'shift.variance.approve.tier2');
  const decides = can(me, 'shift.variance.approve.tier1');
  const mayReport = can(me, 'reports.station.view');
  const today =
    data?.overview?.tradingDay ??
    (tradingDayStart ? tradingDayOf(new Date(), tradingDayStart) : '');
  // RPT-01: a day of the past, also in the address. Needs you and the tanks stay today's.
  // Someone without cash reports has no day to pick.
  const day = data && !data.overview ? null : pickedDay(params.get('day'), today);
  const past = usePastDay(day, mayReport && Boolean(data?.overview));
  const trend = useTrend(day, station, mayReport && Boolean(data?.overview));
  const place = pickedName ?? (several ? 'All stations' : (stations[0]?.name ?? title));
  const heading = day
    ? `${place}, ${formatShortDay(day)}`
    : pickedName
      ? `${pickedName} today`
      : title;
  const whole = (day ? past.data : data?.overview) ?? null;
  const overview = whole ? narrowOverview(whole, station) : null;
  const shown = day ?? today;
  const needs = data ? needsOf(me, data, inbox?.items ?? [], new Date(), several) : [];
  const all = data
    ? shiftRows(
        overview,
        data.approvals.filter(
          (approval) =>
            (!station || approval.stationId === station) && (!day || approval.tradingDay === day),
        ),
      )
    : [];
  const allStations = several && station === null;
  const shiftsTitle = day ? 'Shifts of the day' : 'Today’s shifts';
  const rows = homeRows(overview ? all : [], owner);
  // An accountant's rows and See all go to Shift reports (README section 7).
  const open = decides ? (row: ShiftRow) => openShift(row.shiftId) : null;
  // BIL-08: the tanks belong to the fuel shifts.
  const fuel = usePlanAccess(['forecourt.shifts']) !== 'none';
  const tankStations = stations.filter(
    (each) => (!station || each.id === station) && can(me, 'reports.station.view', each.id),
  );

  return (
    <>
      <PageHead
        title={heading}
        actions={
          <>
            {several ? (
              <StationPicker
                stations={stations}
                value={station}
                onChange={(id) => pick('station', id)}
              />
            ) : null}
            {data?.overview ? (
              <DayPicker value={day} today={today} onChange={(next) => pick('day', next)} />
            ) : null}
          </>
        }
      />
      <NumbersAsk />
      <SetupChecklist />
      {toast ? <Toast key={toast.seq}>{toast.text}</Toast> : null}
      {data ? (
        <NeedsCard
          needs={needs}
          onShift={openShift}
          onSeeAll={openNotifications}
          allStations={station !== null}
        />
      ) : (
        <Card title="Needs you">
          {loadFailed ? (
            <LoadError onRetry={reload}>Today could not be loaded.</LoadError>
          ) : (
            <Loading lines={3} label="Loading what needs you" />
          )}
        </Card>
      )}
      {/* CTO answer of 25 Dec 2026: without cash reports (none, or stock only), Needs you only. */}
      {day && !past.data && data?.overview ? (
        <Card>
          {past.loadFailed ? (
            <LoadError onRetry={past.reload}>The day could not be loaded.</LoadError>
          ) : (
            <Loading lines={4} label="Loading the day" />
          )}
        </Card>
      ) : null}
      {overview ? (
        <>
          <TodayFigures
            overview={overview}
            several={allStations}
            lastWeek={trend.data?.lastWeek ?? null}
          />
          {allStations && whole ? (
            <StationsToday
              overview={whole}
              now={new Date()}
              hrefOf={(id) =>
                decides && !day
                  ? `/shifts?station=${encodeURIComponent(id)}`
                  : `/shift-reports?station=${encodeURIComponent(id)}&day=${shown}`
              }
            />
          ) : (
            <RestOfDay figures={overview.figures} />
          )}
          <div className="two">
            {trend.data ? (
              <SalesByDay days={trend.data.days} today={day ? null : today} />
            ) : (
              <Card title="Sales by day">
                {trend.loadFailed ? (
                  <LoadError onRetry={trend.reload}>Sales by day could not be loaded.</LoadError>
                ) : (
                  <Loading lines={6} label="Loading sales by day" />
                )}
              </Card>
            )}
            {allStations && trend.data ? (
              <ShortThisWeek trend={trend.data} />
            ) : allStations ? null : (
              <PaidCard
                paid={overview.totals.paid}
                today={!day}
                recorded={overview.figures.fuelRecorded}
              />
            )}
          </div>
          {allStations ? (
            <PaidCard
              paid={overview.totals.paid}
              today={!day}
              recorded={overview.figures.fuelRecorded}
            />
          ) : null}
          <Card
            title={shiftsTitle}
            actions={
              <Link className="btn alt" href={decides ? '/shifts' : '/shift-reports'}>
                See all shifts
              </Link>
            }
          >
            <DataTable
              caption={shiftsTitle}
              columns={shiftColumns({ open, several: allStations, today: shown, owner })}
              rows={rows}
              rowKey={(row) => row.shiftId}
              empty={day ? 'No shift that day.' : 'No shift today yet.'}
              phoneRow={(row) => (
                <ShiftPhoneRow row={row} owner={owner} today={shown} onOpen={open} />
              )}
            />
          </Card>
        </>
      ) : null}
      {/* WET-07, WET-08: litres only, so a stock-only grant sees it too. */}
      {fuel && tankStations.length > 0 && today && !day ? (
        <TanksCard stations={tankStations} today={today} />
      ) : null}
      {decides ? (
        <ShiftPanel
          shiftId={shiftId}
          row={all.find((row) => row.shiftId === shiftId)}
          owner={owner}
          tier2Kobo={data?.tier2Kobo ?? null}
          today={today}
          mayReport={mayReport}
          unseen={shiftId ? unseenOf(inbox?.items ?? [], shiftId) : []}
          onSeen={markSeen}
          onClose={() => {
            close();
            // Section 8: the message shows once the panel has gone, so the dialog never covers it.
            if (pending) setToast({ text: pending, seq: Date.now() });
            setPending(null);
          }}
          onDecided={(text) => {
            setPending(text);
            close();
            reload();
            reloadWaiting();
          }}
        />
      ) : null}
    </>
  );
}
