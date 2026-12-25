'use client';

import { Suspense, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { tradingDayOf } from '@dip-ledger/domain';
import { PageHead } from '../../../components/PageHead';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { LimitsForm, limitsOf } from '../../../components/shifts';
import {
  SalesValue,
  emptyText,
  limitsText,
  shiftRows,
  sortRows,
  ShiftPanel,
  ShiftPhoneRow,
  StateChip,
  pumpText,
  shiftState,
  timeText,
  type ShiftRow,
} from '../../../components/shift-panel';
import {
  Card,
  DataTable,
  Difference,
  Loading,
  LoadError,
  NoAccess,
  Switch,
  Toast,
  type Column,
} from '../../../components/ui';
import { Outcome, useData } from '../../../components/useData';
import { ApiError } from '../../../lib/api';
import { can } from '../../../lib/session';
import { formatDay } from '../../../lib/time';

type Show = 'all' | 'waiting' | 'open' | 'closed';
const SHOWS: readonly Show[] = ['all', 'waiting', 'open', 'closed'];
const SHOW_LABEL: Record<Show, string> = {
  all: 'All',
  waiting: 'Waiting',
  open: 'Open',
  closed: 'Closed',
};
/** The Waiting tab holds the shifts sent back for a recount too: they are not done. */
const SHOWN: Record<Show, (row: ShiftRow) => boolean> = {
  all: () => true,
  waiting: (row) => row.status === 'pending_approval',
  open: (row) => row.status === 'open',
  closed: (row) => row.status === 'closed',
};

const load = async () => {
  const [approvals, settings, overview] = await Promise.all([
    api.shiftApprovals(),
    api.settings(),
    // RPT-01: someone who may decide but not read cash reports sees the shifts that wait, nothing more.
    api.overview().catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 403) return null;
      throw error;
    }),
  ]);
  return { approvals, settings, overview };
};

/** "Tuesday 22 December": the day without its year. */
const dayTitle = (day: string) => formatDay(day).replace(/ \d{4}$/, '');

/** SHF-10 to SHF-12, BR-SHF-08, RPT-01: the day's shifts, the ones that wait, their panel and the limits. */
export default function ShiftsPage() {
  const { me } = useOffice();
  if (!can(me, 'shift.variance.approve.tier1'))
    return (
      <>
        <PageHead title="Shifts" />
        <NoAccess />
      </>
    );
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Shifts" />
          <Card>
            <Loading lines={6} label="Loading the shifts" />
          </Card>
        </>
      }
    >
      <Shifts />
    </Suspense>
  );
}

function Shifts() {
  const { me, stations, tradingDayStart, reloadWaiting } = useOffice();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  // `load` is defined once, outside the page, so it keeps its identity between renders.
  const { data, act, message, loadFailed, reload } = useData(load);
  const [open, setOpen] = useState<ShiftRow | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; seq: number } | null>(null);

  const show: Show = SHOWS.find((each) => each === params.get('show')) ?? 'all';
  const station = params.get('station') ?? '';
  const q = params.get('q') ?? '';
  const owner = can(me, 'shift.variance.approve.tier2');
  const mayReport = can(me, 'reports.station.view');
  const several = stations.length > 1;
  const today =
    data?.overview?.tradingDay ??
    (tradingDayStart ? tradingDayOf(new Date(), tradingDayStart) : '');

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value && !(key === 'show' && value === 'all')) next.set(key, value);
    else next.delete(key);
    const query = next.toString();
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  };

  const all = useMemo(() => (data ? shiftRows(data.overview, data.approvals) : []), [data]);
  const inStation = all.filter((row) => !station || row.stationId === station);
  const found = inStation.filter((row) =>
    (row.attendantName ?? '').toLowerCase().includes(q.trim().toLowerCase()),
  );
  const rows = sortRows(found.filter(SHOWN[show]), owner);
  const filtered = Boolean(q.trim()) || Boolean(station);

  const columns: Column<ShiftRow>[] = [
    {
      label: 'Attendant',
      title: true,
      cell: (row) => (
        <button type="button" className="name-button" onClick={() => setOpen(row)}>
          {row.attendantName ?? 'Unknown'}
        </button>
      ),
    },
    { label: 'Pump', cell: (row) => pumpText(row, several) },
    { label: 'Time', cell: (row) => <span className="muted">{timeText(row, today)}</span> },
    { label: 'Sales value', figure: true, cell: (row) => <SalesValue row={row} /> },
    { label: 'Cash difference', cell: (row) => <Difference varianceKobo={row.varianceKobo} /> },
    { label: 'Status', cell: (row) => <StateChip state={shiftState(row, owner)} /> },
  ];

  return (
    <>
      <PageHead title="Shifts" />
      <Outcome message={message} />
      {toast ? <Toast key={toast.seq}>{toast.text}</Toast> : null}
      <div className="head filters">
        <Switch
          label="Show"
          value={show}
          onChange={(value) => setParam('show', value)}
          options={SHOWS.map((each) => ({
            value: each,
            label: `${SHOW_LABEL[each]} ${inStation.filter(SHOWN[each]).length}`,
          }))}
        />
        <div className="actions">
          {several ? (
            <select
              className="field"
              aria-label="Station"
              value={station}
              onChange={(event) => setParam('station', event.target.value)}
            >
              <option value="">All stations</option>
              {stations.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          ) : null}
          <input
            className="field find"
            type="search"
            aria-label="Find an attendant"
            placeholder="Find an attendant"
            value={q}
            onChange={(event) => setParam('q', event.target.value)}
          />
        </div>
      </div>
      <Card title={today ? `Shifts on ${dayTitle(today)}` : 'Shifts'}>
        {data ? (
          <>
            <DataTable
              caption="Shifts"
              columns={columns}
              rows={rows}
              rowKey={(row) => row.shiftId}
              empty={emptyText(show, filtered)}
              phoneRow={(row) => (
                <ShiftPhoneRow row={row} owner={owner} today={today} onOpen={setOpen} />
              )}
            />
            <p className="sm muted limits-text">
              {limitsText(data.settings.varianceTier1Kobo, data.settings.varianceTier2Kobo)}
            </p>
          </>
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The shifts could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the shifts" />
        )}
      </Card>
      {data && can(me, 'company.settings.manage') ? (
        <LimitsForm
          limits={data.settings}
          onSave={(first, second) =>
            void act(
              async () => api.updateSettings(limitsOf(first, second)),
              'Limits saved. Devices use them after their next sync.',
            )
          }
        />
      ) : null}
      <ShiftPanel
        row={open}
        owner={owner}
        tier2Kobo={data?.settings.varianceTier2Kobo ?? null}
        today={today}
        mayReport={mayReport}
        onClose={() => {
          setOpen(null);
          // Section 8: the message shows once the panel has gone, so the dialog never covers it.
          if (pending) setToast({ text: pending, seq: Date.now() });
          setPending(null);
        }}
        onDecided={(text) => {
          setPending(text);
          setOpen(null);
          reload();
          reloadWaiting();
        }}
      />
    </>
  );
}
