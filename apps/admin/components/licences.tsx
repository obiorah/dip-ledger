'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { PlatformLicence } from '@dip-ledger/contracts';
import { api } from '../lib/api';
import { timeText } from '../lib/text';
import { ActionForm, Card, Facts, Problem, Reason, useLoad } from './ui';

/** ADM-04, ONB-06: the licences waiting for a check. */
export function Licences() {
  const { data, error, reload } = useLoad(api.licences);
  return (
    <>
      <h1>Licences to check</h1>
      {error ? <Problem>{error}</Problem> : null}
      {data?.length === 0 ? <p className="muted">No licence is waiting.</p> : null}
      {data?.map((licence) => (
        <Card key={licence.id} title={`${licence.tenantName}: ${licence.stationName}`}>
          <LicenceCheck licence={licence} onDone={reload} />
        </Card>
      ))}
    </>
  );
}

export function LicenceCheck({
  licence,
  onDone,
}: {
  licence: PlatformLicence;
  onDone: () => void;
}) {
  return (
    <>
      <Facts
        items={[
          [
            'Business',
            <Link key="tenant" href={`/tenants/${licence.tenantId}`}>
              {licence.tenantName}
            </Link>,
          ],
          ['Station', `${licence.stationName}, ${licence.stationAddress}`],
          ['Licence number', licence.licenceNo ?? 'Not given'],
          ['Sent', timeText(licence.uploadedAt)],
        ]}
      />
      <OpenLicence id={licence.id} />
      {licence.status === 'pending' ? (
        <div className="columns">
          <ActionForm
            button="Verify"
            send={() => api.decideLicence(licence.id, { decision: 'verified' })}
            onDone={onDone}
          />
          <ActionForm
            button="Reject"
            danger
            send={({ reason }) =>
              api.decideLicence(licence.id, { decision: 'rejected', reason: reason! })
            }
            onDone={onDone}
          >
            <Reason hint="The owner gets it by email." />
          </ActionForm>
        </div>
      ) : null}
    </>
  );
}

/** The link works for 5 minutes, so it is asked for when it is used. Opening is logged. */
export function OpenLicence({ id }: { id: string }) {
  const [error, setError] = useState<string | null>(null);
  const open = () => {
    // Opened in the click itself: a browser stops a window that comes later.
    const tab = window.open('', '_blank');
    api.licenceFile(id).then(
      ({ url }) => {
        setError(null);
        if (!tab) return window.location.assign(url);
        tab.opener = null;
        tab.location.replace(url);
      },
      (failure: Error) => {
        tab?.close();
        setError(failure.message);
      },
    );
  };
  return (
    <>
      <button className="btn alt" onClick={open}>
        Open the file
      </button>
      {error ? <Problem>{error}</Problem> : null}
    </>
  );
}
