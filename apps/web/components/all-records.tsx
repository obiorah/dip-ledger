'use client';

// NFR-08 (ADR 0029): an owner takes the whole business out as one file. A card under Settings.
import { useEffect } from 'react';
import type { BusinessExport } from '@dip-ledger/contracts';
import { EXPORT_LINK_DAYS } from '@dip-ledger/domain';
import { formatLagos } from '../lib/time';
import { api } from './api-client';
import { Card, LoadError, Loading } from './ui';
import { Outcome, useData, type Act } from './useData';

const LOOK_AGAIN_MS = 5_000;

export function AllRecordsCard() {
  const { data, act, message, loadFailed, reload, refresh } = useData(api.businessExports);
  const pending = data?.some(({ status }) => status === 'pending');
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void refresh(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [pending, refresh]);
  return (
    <Card
      className="settings-card"
      id="all-records"
      title="All your records"
      sub="Everything of your business as one ZIP file, for you to keep."
    >
      {loadFailed ? null : <Outcome message={message} />}
      {data ? (
        <AllRecordsView exports={data} act={act} />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>{message?.text ?? 'Your files did not load.'}</LoadError>
      ) : (
        <Loading lines={2} label="Loading your files" />
      )}
    </Card>
  );
}

const STATE: Record<BusinessExport['status'], (one: BusinessExport) => string> = {
  pending: () => 'Being made. You can leave this page.',
  ready: ({ expiresAt }) => `Ready until ${formatLagos(expiresAt!)}.`,
  failed: () => 'Could not be made. Ask again.',
  expired: () => `Deleted after ${EXPORT_LINK_DAYS} days.`,
};

export function AllRecordsView({ exports, act }: { exports: BusinessExport[]; act: Act }) {
  const ask = () =>
    void act(api.askBusinessExport, 'We are making the file. You get an email when it is ready.');
  const download = (id: string) =>
    void act(async () => {
      const { url } = await api.businessExportFile(id);
      window.location.assign(url);
    }, 'The download has started.');
  return (
    <>
      <p>
        One list for each kind of record, which opens in Excel, and every photo. No passwords or
        PINs. It has personal data of your staff in it, so keep it safe. Only owners can ask for it,
        and each time is in your <a href="/audit">audit log</a>.
      </p>
      {exports.length > 0 ? (
        <ul>
          {exports.map((one) => (
            <li key={one.id}>
              {formatLagos(one.requestedAt)}, {one.requestedBy}: {STATE[one.status](one)}{' '}
              {one.status === 'ready' ? (
                <button type="button" className="btn alt" onClick={() => download(one.id)}>
                  Download
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {exports.some(({ status }) => status === 'pending') ? null : (
        <button type="button" className="btn" onClick={ask}>
          Make the file
        </button>
      )}
    </>
  );
}
