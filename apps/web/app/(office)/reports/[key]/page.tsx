'use client';

import '../../../wet-stock.css';
import Link from 'next/link';
import { Suspense, use, useCallback, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { ReportExportQueued, ReportFormat } from '@dip-ledger/contracts';
import { tradingDayOf } from '@dip-ledger/domain';
import { PageHead } from '../../../../components/PageHead';
import { api } from '../../../../components/api-client';
import { useOffice } from '../../../../components/BackOffice';
import { ReportTable } from '../../../../components/reports';
import { Card, ErrorNote, Loading, LoadError, Switch } from '../../../../components/ui';
import { errorText, Outcome, saveFile, useData } from '../../../../components/useData';
import {
  asAtText,
  askedReport,
  oneStationDay,
  exportHint,
  periodProblem,
  periodText,
  type ReportSpan,
} from '../../../../lib/reports';
import { ApiError } from '../../../../lib/api';
import { can } from '../../../../lib/session';

/** RPT-07, RPT-12, RPT-14, NFR-15: one report: its station and days, the table, and Excel and PDF. */
export default function ReportPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = use(params);
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Report" />
          <Card>
            <Loading lines={6} label="Loading the report" />
          </Card>
        </>
      }
    >
      <Report reportKey={key} />
    </Suspense>
  );
}

function Report({ reportKey }: { reportKey: string }) {
  const { me, stations, tradingDayStart } = useOffice();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const today = tradingDayStart ? tradingDayOf(new Date(), tradingDayStart) : '';
  // RPT-03: a report of one station and one day offers no other choice; the list says which those are.
  const loadList = useCallback(() => api.reports.list(), []);
  const list = useData(loadList);
  const oneDay = list.data?.find((each) => each.key === reportKey)?.oneDay ?? false;
  const stationIds = stations.map((each) => each.id);
  const given = askedReport(params, stationIds, today);
  const asked = oneDay ? oneStationDay(given, stationIds) : given;
  const [span, setSpan] = useState<ReportSpan>(asked.span);

  const setParams = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    const query = next.toString();
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  };
  const chooseSpan = (next: ReportSpan) => {
    setSpan(next);
    // One day: the last day of the period.
    if (next === 'day') setParams({ from: asked.to, to: asked.to });
  };
  const shownSpan = oneDay ? 'day' : span;
  const problem = today ? periodProblem(asked.from, asked.to, today) : null;

  const filters = (
    <div className="head filters no-print">
      {oneDay ? null : (
        <Switch
          label="Days"
          value={span}
          onChange={chooseSpan}
          options={[
            { value: 'day', label: 'One day' },
            { value: 'period', label: 'Period' },
          ]}
        />
      )}
      <div className="actions">
        {stations.length > 1 ? (
          <label className="filter-field">
            <span>Station</span>
            <select
              className="field"
              value={asked.stationId}
              onChange={(event) => setParams({ station: event.target.value })}
            >
              {oneDay ? null : <option value="">All stations</option>}
              {stations.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {shownSpan === 'day' ? (
          <label className="filter-field">
            <span>Day</span>
            <input
              className="field"
              type="date"
              max={today || undefined}
              value={asked.to}
              onChange={(event) => setParams({ from: event.target.value, to: event.target.value })}
            />
          </label>
        ) : (
          <>
            <label className="filter-field">
              <span>From</span>
              <input
                className="field"
                type="date"
                max={asked.to || undefined}
                value={asked.from}
                onChange={(event) => setParams({ from: event.target.value })}
              />
            </label>
            <label className="filter-field">
              <span>To</span>
              <input
                className="field"
                type="date"
                max={today || undefined}
                value={asked.to}
                onChange={(event) => setParams({ to: event.target.value })}
              />
            </label>
          </>
        )}
      </div>
    </div>
  );

  if (stations.length === 0)
    return (
      <>
        <PageHead title="Report" />
        <Card>
          <p className="muted">Add a station first: a report shows what a station recorded.</p>
        </Card>
      </>
    );
  if (!today || (!list.data && !list.loadFailed))
    return (
      <>
        <PageHead title="Report" />
        {filters}
        <Card>
          <Loading lines={4} label="Loading the report" />
        </Card>
      </>
    );
  if (problem)
    return (
      <>
        <PageHead title="Report" />
        {filters}
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      </>
    );
  return (
    <Figures
      key={`${asked.stationId} ${asked.from} ${asked.to}`}
      reportKey={reportKey}
      stationId={asked.stationId}
      from={asked.from}
      to={asked.to}
      mayExportCompany={can(me, 'reports.company.export')}
      filters={filters}
    />
  );
}

function Figures({
  reportKey,
  stationId,
  from,
  to,
  mayExportCompany,
  filters,
}: {
  reportKey: string;
  stationId: string;
  from: string;
  to: string;
  mayExportCompany: boolean;
  filters: ReactNode;
}) {
  const load = useCallback(
    () => api.reports.report(reportKey, { stationId, from, to }),
    [reportKey, stationId, from, to],
  );
  const { data, message, loadFailed, reload } = useData(load);
  const [saving, setSaving] = useState<ReportFormat | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [queued, setQueued] = useState<ReportExportQueued | null>(null);

  const save = async (format: ReportFormat) => {
    setSaving(format);
    setSaveError(null);
    setQueued(null);
    const asked = { stationId, from, to };
    try {
      const { name, file } = await api.reports.export(reportKey, asked, format);
      saveFile(name, file);
    } catch (error) {
      // RPT-12: too many rows to wait for. The worker makes the file and emails its page.
      if (error instanceof ApiError && error.code === 'TOO_MANY_ROWS')
        await api.reports.requestExport(reportKey, asked, format).then(setQueued, (refused) => {
          setSaveError(errorText(refused));
        });
      else setSaveError(errorText(error));
    } finally {
      setSaving(null);
    }
  };

  if (!data)
    return (
      <>
        <PageHead title="Report" />
        {filters}
        <Card>
          {loadFailed ? (
            <LoadError onRetry={reload}>
              {message?.text ?? 'The report could not be loaded.'}{' '}
              <Link href="/reports">All reports</Link>
            </LoadError>
          ) : (
            <Loading lines={6} label="Loading the report" />
          )}
        </Card>
      </>
    );

  const hint = exportHint(stationId, mayExportCompany);
  return (
    <>
      <PageHead
        title={data.title}
        sub={`${data.stationName}, ${periodText(data.from, data.to)}. ${asAtText(data.asAt)}.`}
        actions={
          <span className="actions no-print">
            <button
              type="button"
              className="btn alt"
              disabled={saving !== null || hint !== null}
              title={hint ?? undefined}
              onClick={() => void save('xlsx')}
            >
              {saving === 'xlsx' ? 'Making the Excel file…' : 'Excel'}
            </button>
            <button
              type="button"
              className="btn alt"
              disabled={saving !== null || hint !== null}
              title={hint ?? undefined}
              onClick={() => void save('pdf')}
            >
              {saving === 'pdf' ? 'Making the PDF…' : 'PDF'}
            </button>
          </span>
        }
      />
      {filters}
      {hint ? <p className="muted no-print">{hint}</p> : null}
      {saveError ? (
        <ErrorNote>
          <p>{saveError}</p>
        </ErrorNote>
      ) : null}
      {queued ? (
        <p className="warn-box" role="status">
          This report is long, so its file is made in the background.{' '}
          {queued.emailed ? 'We email you a link when it is ready. ' : ''}
          <Link href={`/reports/exports/${queued.exportId}`}>Open its page</Link>
        </p>
      ) : null}
      <Outcome message={message} />
      <ReportTable report={data} />
    </>
  );
}
