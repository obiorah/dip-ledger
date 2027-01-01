'use client';

// ADM-06: support access. The owner's card under Settings, and the line a platform admin sees above every page.
import { useEffect, useState, type FormEvent } from 'react';
import type { SupportGrantInput, SupportOverview } from '@dip-ledger/contracts';
import { SUPPORT_HOURS } from '@dip-ledger/domain';
import { ApiError, type Me } from '../lib/api';
import { formatLagos } from '../lib/time';
import { api } from './api-client';
import { Card, LoadError, Loading } from './ui';
import { Outcome, useData, type Act } from './useData';

const ASK_AGAIN_MS = 30_000;
type Access = SupportGrantInput['access'];

export function SupportAccessCard() {
  const { data, act, message, loadFailed, reload } = useData(api.supportAccess);
  return (
    <Card
      className="settings-card"
      id="support-access"
      title="Support access"
      sub="Dip Ledger’s team sees nothing of your business until you let them."
    >
      {loadFailed ? null : <Outcome message={message} />}
      {data ? (
        <SupportAccessView access={data} act={act} />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>{message?.text ?? 'Support access did not load.'}</LoadError>
      ) : (
        <Loading lines={2} label="Loading support access" />
      )}
    </Card>
  );
}

export function SupportAccessView({ access, act }: { access: SupportOverview; act: Act }) {
  const { read, write } = access;
  const end = (kind: Access) => {
    const grant = access.grants.find(
      (one) => one.access === kind && !one.endedAt && Date.parse(one.expiresAt) > Date.now(),
    );
    if (grant) void act(() => api.endSupport(grant.id), 'Ended. They are out.');
  };
  return (
    <>
      {read ? (
        <p>
          Support can look at everything until <strong>{formatLagos(read)}</strong>.{' '}
          <button type="button" className="btn alt" onClick={() => end('read')}>
            End it now
          </button>
        </p>
      ) : (
        <>
          <p>
            They see every page as you do and can change nothing. Each page they open is in your{' '}
            <a href="/audit">audit log</a>. You can end it at any time.
          </p>
          <Open access="read" button="Let support look" act={act} />
        </>
      )}
      {!read ? null : write ? (
        <p>
          Support can also change station setup until <strong>{formatLagos(write)}</strong>.{' '}
          <button type="button" className="btn alt" onClick={() => end('write')}>
            Stop changes
          </button>
        </p>
      ) : (
        <details className="add-form">
          <summary>Let them change station setup too</summary>
          <p>
            Business details, stations, tanks and pumps. No money, stock, prices, people or devices.
          </p>
          <Open access="write" button="Allow changes" act={act} />
        </details>
      )}
    </>
  );
}

function Open({ access, button, act }: { access: Access; button: string; act: Act }) {
  const [hours, setHours] = useState<SupportGrantInput['hours']>(1);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(() => api.openSupport({ access, hours }), 'Support access is open.');
  };
  return (
    <form className="form-row setup-form" onSubmit={submit}>
      <label className="form-field">
        <span>For</span>
        <select
          className="field"
          value={hours}
          onChange={(event) => setHours(Number(event.target.value) as typeof hours)}
        >
          {SUPPORT_HOURS.map((each) => (
            <option key={each} value={each}>
              {each === 1 ? '1 hour' : `${each} hours`}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="btn">
        {button}
      </button>
    </form>
  );
}

/** A lost connection is not the end of the access. */
const ifOver = (onEnded: () => void) => (error: unknown) => {
  if (error instanceof ApiError && error.status === 401) onEnded();
};

/**
 * Above every page while a platform admin looks in. It tells the API which page is open, for the owner's audit log,
 * and asks now and then whether the access still stands, so an open page closes too.
 */
export function SupportBar({
  me,
  pathname,
  onEnded,
  onLeave,
}: {
  me: Me;
  pathname: string;
  onEnded: () => void;
  onLeave: () => void;
}) {
  const active = me.support !== undefined;
  useEffect(() => {
    if (active) api.supportPage(pathname).catch(ifOver(onEnded));
  }, [active, pathname, onEnded]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void api.me().catch(ifOver(onEnded)), ASK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [active, onEnded]);
  if (!me.support) return null;
  const business = me.businesses[0]?.name ?? 'this business';
  return (
    <div className="plan-banner warn no-print" role="status">
      <span>
        You are looking at {business} as Dip Ledger support until {formatLagos(me.support.until)}.{' '}
        {me.support.mayWrite ? 'You can change station setup only.' : 'You can change nothing.'} The
        owner sees each page you open.
      </span>
      <button type="button" className="btn alt" onClick={onLeave}>
        Leave
      </button>
    </div>
  );
}
