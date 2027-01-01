'use client';

// ONB-06: a station's NMDPRA licence, sent by the owner and checked by the Dip Ledger team. It stops nothing.
import { useCallback, useState, type FormEvent } from 'react';
import type { LicenceUploadInput, StationLicence } from '@dip-ledger/contracts';
import { LICENCE_MAX_BYTES, LICENCE_TYPES, VERIFICATION_NAMES } from '@dip-ledger/domain';
import { formatLagos } from '../lib/time';
import { api } from './api-client';
import { Card, Chip, LoadError, Loading, type ChipTone } from './ui';
import { Outcome, useData, type Act } from './useData';

const TONES: Record<StationLicence['status'], ChipTone> = {
  unverified: 'plain',
  pending: 'wait',
  verified: 'closed',
  rejected: 'back',
};

/** What to say about a chosen file before it is sent; the API looks at what it really is. */
export function licenceProblem(file: { type: string; size: number }): string | null {
  if (!(LICENCE_TYPES as readonly string[]).includes(file.type))
    return 'Choose a PDF, a JPEG or a PNG file.';
  if (file.size > LICENCE_MAX_BYTES) return 'The file is larger than 10 MB. Choose a smaller one.';
  return file.size === 0 ? 'The file is empty. Choose another.' : null;
}

export function LicenceCard({ stationId }: { stationId: string }) {
  const load = useCallback(() => api.stationLicence(stationId), [stationId]);
  const { data, act, message, loadFailed, reload } = useData(load);
  return (
    <Card title="NMDPRA licence">
      <Outcome message={message} />
      {data ? (
        <LicenceView licence={data} stationId={stationId} act={act} />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>{message?.text ?? 'The licence did not load.'}</LoadError>
      ) : (
        <Loading lines={2} label="Loading the licence" />
      )}
    </Card>
  );
}

export function LicenceView({
  licence,
  stationId,
  act,
}: {
  licence: StationLicence;
  stationId: string;
  act: Act;
}) {
  return (
    <>
      <p>
        <Chip tone={TONES[licence.status]}>{VERIFICATION_NAMES[licence.status]}</Chip>{' '}
        {licence.status === 'pending' && licence.uploadedAt
          ? `Sent on ${formatLagos(licence.uploadedAt)}. We email you when it is checked.`
          : ''}
        {licence.status === 'rejected' ? `${licence.reason}. Send another file.` : ''}
        {licence.status === 'verified' && licence.decidedAt
          ? `Checked on ${formatLagos(licence.decidedAt)}.`
          : ''}
        {licence.status === 'unverified'
          ? 'Send the licence so we can verify the station. You can use everything meanwhile.'
          : ''}
      </p>
      {licence.mayUpload ? (
        licence.status === 'unverified' || licence.status === 'rejected' ? (
          <SendLicence stationId={stationId} act={act} />
        ) : (
          <details className="add-form">
            <summary>Send another file</summary>
            <SendLicence stationId={stationId} act={act} />
          </details>
        )
      ) : null}
    </>
  );
}

function SendLicence({ stationId, act }: { stationId: string; act: Act }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    const sent = await act(async () => {
      const problem = file ? licenceProblem(file) : 'Choose a file.';
      if (problem) throw new Error(problem);
      await api.sendLicence(stationId, file!, file!.type as LicenceUploadInput['contentType']);
    }, 'Licence sent. We email you when it is checked.');
    setBusy(false);
    if (!sent) return;
    form.reset();
    setFile(null);
  };
  return (
    <form className="form-row setup-form" onSubmit={(event) => void send(event)}>
      <input
        className="grow"
        type="file"
        aria-label="Licence file: PDF, JPEG or PNG, up to 10 MB"
        accept={LICENCE_TYPES.join(',')}
        required
        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
      />
      <button type="submit" className="btn" disabled={busy}>
        {busy ? 'Sending…' : 'Send'}
      </button>
    </form>
  );
}
