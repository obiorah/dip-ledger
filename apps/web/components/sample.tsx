'use client';

// ONB-05 (ADR 0034): sample data. The owner's card that loads and removes it, and the line above every page inside it,
// which nobody can put away.
import { useState } from 'react';
import type { OpenSample, SampleState } from '@dip-ledger/contracts';
import { FEATURE_NAMES, isFeatureKey } from '@dip-ledger/domain';
import type { Me } from '../lib/api';
import { activeSample, can } from '../lib/session';
import { api } from './api-client';
import { useOffice } from './BackOffice';
import { Card, ErrorNote, LoadError, Loading } from './ui';
import { errorText, useData } from './useData';

/** What the sample shows that the owner's own plan lacks. */
export interface SamplePlan {
  name: string;
  lacks: string[];
}

/** Every page is read again in the other business, from Home: for a sample on its last day, as its "today" is empty. */
async function openBusiness(tenantId: string, day?: string): Promise<void> {
  await api.setActiveBusiness(tenantId);
  window.location.assign(day ? `/?day=${day}` : '/');
}
const openSample = ({ tenantId, lastDay }: OpenSample) => openBusiness(tenantId, lastDay);

/** Runs a slow step once at a time and says why it failed. */
function useStep() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (step: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    step().catch((reason: unknown) => {
      setError(errorText(reason));
      setBusy(false);
    });
  };
  return { busy, error, run };
}

function RemoveSample({ busy, onRemove }: { busy: boolean; onRemove: () => void }) {
  const [sure, setSure] = useState(false);
  if (!sure)
    return (
      <button type="button" className="btn alt" disabled={busy} onClick={() => setSure(true)}>
        Remove sample data
      </button>
    );
  return (
    <span className="sample-sure">
      <span>Remove all of it for good? Your own business is not touched.</span>
      <button type="button" className="btn danger" disabled={busy} onClick={onRemove}>
        {busy ? 'Removing…' : 'Yes, remove it'}
      </button>
      <button type="button" className="btn alt" disabled={busy} onClick={() => setSure(false)}>
        Keep it
      </button>
    </span>
  );
}

export function SampleBarView({
  me,
  plan,
  busy,
  error,
  onBack,
  onRemove,
}: {
  me: Me;
  plan: SamplePlan | null;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onRemove: () => void;
}) {
  const sample = activeSample(me);
  if (!sample) return null;
  const own = me.businesses.find((one) => one.id === sample.sampleOf)?.name ?? 'your business';
  const lacks = (plan?.lacks ?? []).map((key) => (isFeatureKey(key) ? FEATURE_NAMES[key] : key));
  return (
    <div className="plan-banner sample" role="status">
      <span>
        <strong>Sample data. Nothing here is real.</strong>{' '}
        {lacks.length > 0
          ? `It shows the ${plan!.name} plan. Your plan does not include: ${lacks.join(', ')}.`
          : 'Try anything you like.'}
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </span>
      <span className="sample-actions no-print">
        <button type="button" className="btn" disabled={busy} onClick={onBack}>
          Back to {own}
        </button>
        <RemoveSample busy={busy} onRemove={onRemove} />
      </span>
    </div>
  );
}

export function SampleBar({ me, plan }: { me: Me; plan: SamplePlan | null }) {
  const { busy, error, run } = useStep();
  return (
    <SampleBarView
      me={me}
      plan={plan}
      busy={busy}
      error={error}
      onBack={() => run(() => openBusiness(activeSample(me)!.sampleOf!))}
      onRemove={() => run(async () => openBusiness((await api.removeSample()).tenantId))}
    />
  );
}

export function SampleCardView({
  sample,
  busy,
  error,
  onLoad,
  onOpen,
  onRemove,
}: {
  sample: SampleState;
  busy: boolean;
  error: string | null;
  onLoad: () => void;
  onOpen: (sample: OpenSample) => void;
  onRemove: () => void;
}) {
  return (
    <>
      {sample.state === 'none' ? (
        <>
          <p>
            A made-up station with a week of shifts, tank dips, a delivery, shop sales and bank
            lodgements. It opens as a business of its own. Nothing in it is real, nothing is sent
            from it, and it is not on your bill.
          </p>
          <button type="button" className="btn" disabled={busy} onClick={onLoad}>
            {busy ? 'Making it. This takes a few seconds…' : 'Load sample data'}
          </button>
        </>
      ) : sample.state === 'ready' ? (
        <>
          <p>Your sample data is ready. Your own business stays as it is.</p>
          <div className="sample-actions">
            <button type="button" className="btn" disabled={busy} onClick={() => onOpen(sample)}>
              Open sample data
            </button>
            <RemoveSample busy={busy} onRemove={onRemove} />
          </div>
        </>
      ) : (
        <p>Your sample data is being made or removed. Look again in a minute.</p>
      )}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
    </>
  );
}

/** Under Settings and on the set-up page, for an owner in their own business. */
export function SampleCard() {
  const { me } = useOffice();
  const owner = me.roles.some(({ role }) => role === 'owner');
  return can(me, 'company.settings.manage') && owner && !me.support && !activeSample(me) ? (
    <LoadedSampleCard />
  ) : null;
}

function LoadedSampleCard() {
  const { data, loadFailed, message, reload, refresh } = useData(api.sample);
  const { busy, error, run } = useStep();
  return (
    <Card
      className="settings-card"
      id="sample-data"
      title="Sample data"
      sub="See what every page looks like with a week of work in it."
    >
      {data ? (
        <SampleCardView
          sample={data}
          busy={busy}
          error={error}
          onLoad={() => run(async () => openSample(await api.loadSample()))}
          onOpen={(sample) => run(() => openSample(sample))}
          onRemove={() =>
            run(async () => {
              await api.removeSample();
              // The business is out of the menu too.
              window.location.reload();
              await refresh();
            })
          }
        />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>{message?.text ?? 'This did not load.'}</LoadError>
      ) : (
        <Loading lines={2} label="Loading" />
      )}
    </Card>
  );
}
