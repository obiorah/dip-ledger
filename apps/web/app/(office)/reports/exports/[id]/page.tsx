'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { PageHead } from '../../../../../components/PageHead';
import { api } from '../../../../../components/api-client';
import { Card, ErrorNote, Loading, LoadError } from '../../../../../components/ui';
import { errorText, useData } from '../../../../../components/useData';
import { exportStateText, periodText } from '../../../../../lib/reports';

const LOOK_AGAIN_MS = 5_000;

/**
 * RPT-12: where the emailed link of a big export leads. Only whoever asked for it, signed in, gets the file, at an
 * address that works for a few minutes.
 */
export default function ExportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const load = useCallback(() => api.reports.exported(id), [id]);
  const { data, message, loadFailed, reload, refresh } = useData(load);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const pending = data?.status === 'pending';
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void refresh(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [pending, refresh]);

  const download = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const { url } = await api.reports.exportedFile(id);
      window.location.assign(url);
    } catch (error) {
      setProblem(errorText(error));
      void refresh();
    } finally {
      setBusy(false);
    }
  };

  if (!data)
    return (
      <>
        <PageHead title="Exported report" />
        <Card>
          {loadFailed ? (
            <LoadError onRetry={reload}>
              {message?.text ?? 'The export could not be loaded.'}{' '}
              <Link href="/reports">All reports</Link>
            </LoadError>
          ) : (
            <Loading lines={3} label="Loading the export" />
          )}
        </Card>
      </>
    );
  return (
    <>
      <PageHead title={data.title} sub={`${data.stationName}, ${periodText(data.from, data.to)}`} />
      <Card title={data.format === 'pdf' ? 'PDF file' : 'Excel file'}>
        <p role="status">{exportStateText(data)}</p>
        {problem ? (
          <ErrorNote>
            <p>{problem}</p>
          </ErrorNote>
        ) : null}
        <div className="export-actions">
          {data.status === 'ready' ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void download()}>
              Download
            </button>
          ) : null}
          <Link href="/reports">All reports</Link>
        </div>
      </Card>
    </>
  );
}
