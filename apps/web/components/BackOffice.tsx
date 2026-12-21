'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { NotificationInbox } from '@dip-ledger/contracts';
import { ApiError, type Me, type Station } from '../lib/api';
import { forgetPush, thisBrowser, type PushState } from '../lib/push';
import { can, PAGES, tenantStep } from '../lib/session';
import { api } from './api-client';
import { BusinessChooser } from './BusinessChooser';
import { useInbox } from './useInbox';
import { usePush } from './usePush';

interface Office {
  me: Me;
  stations: Station[];
  stationName: (id: string | null) => string;
  /** NOT-01: null until it has loaded. */
  inbox: NotificationInbox | null;
  reloadInbox: () => Promise<void>;
  /** NOT-07: push messages in this browser. null until it is known. */
  push: PushState | null;
  turnPush: (on: boolean) => Promise<void>;
}

const OfficeContext = createContext<Office | null>(null);

/** The signed-in user, their active business and its stations. Only inside <BackOffice>. */
export function useOffice(): Office {
  const office = useContext(OfficeContext);
  if (!office) throw new Error('useOffice used outside <BackOffice>');
  return office;
}

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'choose'; me: Me; message: string | null }
  | { kind: 'none' }
  | { kind: 'ready'; me: Me; stations: Station[] };

/** PLT-08: loads the session, makes sure a business is active, then shows the back office. */
export function BackOffice({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const { inbox, reload } = useInbox(state.kind === 'ready' ? state.me.activeTenantId : null);
  const { push, turnPush } = usePush(state.kind === 'ready' ? state.me : null);

  const apply = useCallback(
    (next: State | 'signed-out') => {
      if (next === 'signed-out') router.replace(`/sign-in?next=${encodeURIComponent(pathname)}`);
      else setState(next);
    },
    [router, pathname],
  );

  const load = useCallback(
    (message: string | null = null) => resolveState(message).then(apply),
    [apply],
  );

  useEffect(() => {
    let live = true;
    void resolveState(null).then((next) => {
      if (live) apply(next);
    });
    return () => {
      live = false;
    };
  }, [apply]);

  const choose = async (tenantId: string) => {
    setState({ kind: 'loading' });
    try {
      await api.setActiveBusiness(tenantId);
      await load();
    } catch {
      // The API refused and cleared the active business (fail safe): ask again.
      await load('You can no longer open that business. Choose another.');
    }
  };

  const signOut = async () => {
    try {
      await Promise.allSettled([forgetPush(thisBrowser())]);
      await api.signOut();
    } finally {
      router.replace('/sign-in');
    }
  };

  if (state.kind === 'loading') return <main className="narrow">Loading…</main>;
  if (state.kind === 'error') {
    return (
      <main className="narrow">
        <p className="error">{state.message}</p>
        <button type="button" onClick={() => void load()}>
          Try again
        </button>
      </main>
    );
  }
  if (state.kind === 'none') {
    return (
      <main className="narrow">
        <h1>No business</h1>
        <p>Your account is not active in any business. Ask the owner to invite you again.</p>
        <button type="button" onClick={() => void signOut()}>
          Sign out
        </button>
      </main>
    );
  }
  if (state.kind === 'choose') {
    return (
      <BusinessChooser
        businesses={state.me.businesses}
        message={state.message}
        onChoose={(id) => void choose(id)}
      />
    );
  }

  const { me, stations } = state;
  const names = new Map(stations.map((station) => [station.id, station.name]));
  const office: Office = {
    me,
    stations,
    stationName: (id) => (id === null ? 'All stations' : (names.get(id) ?? 'Another station')),
    inbox,
    reloadInbox: reload,
    push,
    turnPush,
  };
  return (
    <OfficeContext.Provider value={office}>
      <header className="topbar">
        <Link href="/" aria-label="Dip Ledger home">
          <Image
            className="logo"
            src="/brand/dipledger-logo.svg"
            alt="Dip Ledger"
            width={95}
            height={28}
            priority
            unoptimized
          />
        </Link>
        {me.businesses.length > 1 ? (
          <select
            aria-label="Business"
            value={me.activeTenantId ?? ''}
            onChange={(event) => void choose(event.target.value)}
          >
            {me.businesses.map((business) => (
              <option key={business.id} value={business.id}>
                {business.name}
              </option>
            ))}
          </select>
        ) : (
          <span>{me.businesses[0]?.name}</span>
        )}
        <nav>
          {PAGES.filter((page) => can(me, page.permission)).map((page) => (
            <Link
              key={page.href}
              href={page.href}
              className={pathname.startsWith(page.href) ? 'active' : undefined}
            >
              {page.label}
            </Link>
          ))}
        </nav>
        <span className="spacer" />
        <Link
          href="/notifications"
          className={pathname.startsWith('/notifications') ? 'bell active' : 'bell'}
        >
          Notifications
          {inbox?.unread ? (
            <span className="count" aria-label={`${inbox.unread} unread`}>
              {inbox.unread}
            </span>
          ) : null}
        </Link>
        <span>{me.user?.name}</span>
        <button type="button" onClick={() => void signOut()}>
          Sign out
        </button>
      </header>
      <main>{children}</main>
    </OfficeContext.Provider>
  );
}

/** Works out what to show from the session, activating the only business. No state is set here. */
async function resolveState(message: string | null): Promise<State | 'signed-out'> {
  try {
    let me = await api.me();
    let step = tenantStep(me);
    if (step.kind === 'activate') {
      await api.setActiveBusiness(step.tenantId);
      me = await api.me();
      step = tenantStep(me);
    }
    if (step.kind === 'choose') return { kind: 'choose', me, message };
    if (step.kind === 'none' || step.kind === 'activate') return { kind: 'none' };
    return { kind: 'ready', me, stations: await api.stations() };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return 'signed-out';
    return {
      kind: 'error',
      message: error instanceof Error ? error.message : 'Could not load your account.',
    };
  }
}
