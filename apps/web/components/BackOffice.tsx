'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { DayStart } from '@dip-ledger/domain';
import type { NotificationInbox } from '@dip-ledger/contracts';
import { ApiError, type Me, type Station } from '../lib/api';
import { forgetPush, thisBrowser, type PushState } from '../lib/push';
import type { Entitlements } from '../lib/billing-api';
import {
  activeSample,
  barredPage,
  can,
  featureAccess,
  PAGE_FEATURES,
  pageAt,
  scopeText,
  tenantStep,
} from '../lib/session';
import { api } from './api-client';
import { BusinessChooser } from './BusinessChooser';
import { Icon } from './Icon';
import { NotificationsButton } from './NotificationsButton';
import { NotificationsPanel } from './NotificationsPanel';
import { PageHead } from './PageHead';
import { Sheet } from './Sheet';
import { NoAccess } from './ui';
import { Announcements } from './announcements';
import { FeaturePart, PlanProvider } from './plan-access';
import { PlanBanner } from './plan-hint';
import { SampleBar, type SamplePlan } from './sample';
import { SupportBar } from './support';
import { SideMenu } from './SideMenu';
import { useInbox, type RecordChanges } from './useInbox';
import { usePush } from './usePush';

interface Office {
  me: Me;
  stations: Station[];
  stationName: (id: string | null) => string;
  /** NOT-01: null until it has loaded. */
  inbox: NotificationInbox | null;
  reloadInbox: () => Promise<void>;
  /** PERF-5: when something was recorded in the business. */
  records: RecordChanges;
  /** NOT-07: push messages in this browser. null until it is known. */
  push: PushState | null;
  turnPush: (on: boolean) => Promise<void>;
  /** BR-NUM-04: when the business's trading day starts; null if it could not be read. */
  tradingDayStart: DayStart | null;
  /** SHF-11: the count on Shifts in the menu; call after a decision. */
  reloadWaiting: () => void;
  /** NOT-01: opens the notifications panel (README section 7). */
  openNotifications: () => void;
  /** BR-SHF-03: marks notifications read, then reads the inbox again. Throws when the API refuses. */
  markSeen: (ids: string[]) => Promise<void>;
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
  /** ADM-06: the owner took it back, the time is up, or the admin signed out of the console. */
  | { kind: 'support-ended' }
  | {
      kind: 'ready';
      me: Me;
      stations: Station[];
      tradingDayStart: DayStart | null;
      /** BIL-08: what the plan includes; null if it could not be read. */
      plan: Entitlements | null;
      /** ONB-05: in sample data, its plan. */
      sample: SamplePlan | null;
    };

/** PLT-08: loads the session, makes sure a business is active, then shows the back office. */
export function BackOffice({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const { inbox, reload, records } = useInbox(
    state.kind === 'ready' ? state.me.activeTenantId : null,
    !(state.kind === 'ready' && state.me.support),
  );
  const { push, turnPush } = usePush(state.kind === 'ready' ? state.me : null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const openNotifications = useCallback(() => setNotesOpen(true), []);
  const markSeen = useCallback(
    async (ids: string[]) => {
      await api.readNotifications(ids);
      await reload();
    },
    [reload],
  );
  const [waiting, setWaiting] = useState<number | null>(null);
  const approver =
    state.kind === 'ready' &&
    can(state.me, 'shift.variance.approve.tier1') &&
    featureAccess(state.plan, ['forecourt.shifts']) !== 'none';

  // SHF-11: the count on Shifts. It is read again on every page change, whenever a notification arrives
  // (a new approval, a decision) and when a page asks, so it follows decisions made here or elsewhere.
  const [waitingAsked, setWaitingAsked] = useState(0);
  const reloadWaiting = useCallback(() => setWaitingAsked((times) => times + 1), []);
  useEffect(() => {
    if (!approver) return;
    let live = true;
    api.shiftApprovals().then(
      (approvals) => live && setWaiting(approvals.length),
      () => live && setWaiting(null),
    );
    return () => {
      live = false;
    };
  }, [approver, pathname, inbox, waitingAsked]);

  const apply = useCallback(
    (next: State | 'signed-out') => {
      if (next === 'signed-out') router.replace(`/sign-in?next=${encodeURIComponent(pathname)}`);
      else setState(next);
    },
    [router, pathname],
  );

  /** The page the plan was last read for; the first is read with the session. */
  const readAt = useRef(pathname);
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

  // BIL-08: the plan again on every page change, so the menu, the pages and the line above them follow it as soon
  // as it is paid or changed.
  const planOf = state.kind === 'ready' ? state.me.activeTenantId : null;
  useEffect(() => {
    if (!planOf || readAt.current === pathname) return;
    readAt.current = pathname;
    let live = true;
    api.billing.entitlements().then(
      (plan) =>
        live &&
        setState((now) =>
          now.kind === 'ready' && now.me.activeTenantId === planOf ? { ...now, plan } : now,
        ),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [planOf, pathname]);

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

  // Nothing of the business stays on the screen once support access is over.
  const supportEnded = useCallback(() => void load(), [load]);
  const leaveSupport = async () => {
    await api.leaveSupport().catch(() => undefined);
    router.replace('/sign-in');
  };

  const signOut = async () => {
    if (state.kind === 'ready' && state.me.support) return leaveSupport();
    try {
      await Promise.allSettled([forgetPush(thisBrowser())]);
      await api.signOut();
    } finally {
      router.replace('/sign-in');
    }
  };

  if (state.kind === 'loading') {
    return (
      <main className="auth">
        <div className="card auth-card">
          <p className="muted">Loading…</p>
        </div>
      </main>
    );
  }
  if (state.kind === 'error') {
    return (
      <main className="auth">
        <div className="card auth-card">
          <p className="error-text" role="alert">
            {state.message}
          </p>
          <div className="auth-actions">
            <button type="button" className="btn" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      </main>
    );
  }
  if (state.kind === 'support-ended') {
    return (
      <main className="auth">
        <div className="card auth-card">
          <h1>Support access has ended</h1>
          <p>The owner can open it again under Settings. Then go in from the platform console.</p>
          <div className="auth-actions">
            <button type="button" className="btn" onClick={() => void leaveSupport()}>
              Leave
            </button>
          </div>
        </div>
      </main>
    );
  }
  if (state.kind === 'none') {
    return (
      <main className="auth">
        <div className="card auth-card">
          <h1>No business</h1>
          <p>Your account is not active in any business. Ask the owner to invite you again.</p>
          <div className="auth-actions">
            <button type="button" className="btn" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        </div>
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

  const { me, stations, tradingDayStart, plan, sample } = state;
  const barred = barredPage(me, pathname);
  const needs = PAGE_FEATURES[pageAt(pathname)?.href ?? ''];
  const access = featureAccess(plan, needs);
  const names = new Map(stations.map((station) => [station.id, station.name]));
  const office: Office = {
    me,
    stations,
    stationName: (id) => (id === null ? 'All stations' : (names.get(id) ?? 'Another station')),
    inbox,
    reloadInbox: reload,
    push,
    turnPush,
    tradingDayStart,
    reloadWaiting,
    openNotifications,
    markSeen,
    records,
  };
  const menu = (
    <SideMenu
      me={me}
      pathname={pathname}
      scope={scopeText(stations)}
      waiting={approver ? waiting : null}
      plan={plan}
      sample={sample}
      onChooseBusiness={(id) => void choose(id)}
      onSignOut={() => void signOut()}
    />
  );
  return (
    <OfficeContext.Provider value={office}>
      <PlanProvider value={plan && { plan, owner: can(me, 'subscription.manage') }}>
        <div className="shell">
          {/* At 1130 px and below the menu is a drawer opened from this bar. */}
          <header className="topbar">
            <button
              type="button"
              className="iconbtn"
              aria-label="Open menu"
              aria-haspopup="dialog"
              onClick={() => setMenuOpen(true)}
            >
              <Icon name="menu" size={24} />
            </button>
            <Link href="/" aria-label="Dip Ledger home" className="topbar-logo">
              <Image
                className="logo"
                src="/brand/dipledger-logo.svg"
                alt="Dip Ledger"
                width={102}
                height={30}
                priority
                unoptimized
              />
            </Link>
            <NotificationsButton unread={inbox?.unread ?? 0} compact onOpen={openNotifications} />
          </header>
          <nav className="side" aria-label="Main menu">
            {menu}
          </nav>
          <Sheet open={menuOpen} onClose={() => setMenuOpen(false)} side="left" label="Main menu">
            {/* Choosing a link closes the drawer, also when it is the page already open. */}
            <nav
              className="side drawer"
              aria-label="Main menu"
              onClick={(event) => {
                if ((event.target as Element).closest('a')) setMenuOpen(false);
              }}
            >
              {menu}
            </nav>
          </Sheet>
          <main className="main">
            <div className="wrap">
              <SupportBar
                me={me}
                pathname={pathname}
                onEnded={supportEnded}
                onLeave={() => void leaveSupport()}
              />
              <SampleBar me={me} plan={sample} />
              {/* BR-SUB-09: the page says itself what the plan has no more. */}
              <PlanBanner
                me={me}
                pathname={pathname}
                plan={plan && access === 'view' ? { ...plan, viewOnly: [] } : plan}
              />
              {activeSample(me) ? null : <Announcements key={me.activeTenantId} />}
              {/* W150: a page opened by its address without its permission. The API refuses its data anyway. */}
              {barred ? (
                <>
                  <PageHead title={barred.label} />
                  <NoAccess />
                </>
              ) : access === 'none' ? (
                // BIL-08: opened by its address, without its feature in the plan.
                <>
                  <PageHead title={pageAt(pathname)!.label} />
                  <FeaturePart needs={needs}>{null}</FeaturePart>
                </>
              ) : (
                <FeaturePart needs={needs}>{children}</FeaturePart>
              )}
            </div>
          </main>
        </div>
        <NotificationsPanel
          open={notesOpen}
          me={me}
          inbox={inbox}
          several={stations.length > 1}
          onClose={() => setNotesOpen(false)}
          onRead={(ids) => void markSeen(ids).catch(() => undefined)}
        />
      </PlanProvider>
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
    const [stations, settings, plan] = await Promise.all([
      api.stations(),
      // The trading day in the page head; the back office works without it.
      api.settings().catch(() => null),
      // BIL-08: without it every page shows, and the API says what the plan lacks.
      api.billing.entitlements().catch(() => null),
    ]);
    return {
      kind: 'ready',
      me,
      stations,
      tradingDayStart: settings?.tradingDays ?? null,
      plan,
      sample:
        activeSample(me) && plan?.plan
          ? { name: plan.plan.name, lacks: plan.sample?.lacks ?? [] }
          : null,
    };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'SUPPORT_ENDED')
      return { kind: 'support-ended' };
    if (error instanceof ApiError && error.status === 401) return 'signed-out';
    return {
      kind: 'error',
      message: error instanceof Error ? error.message : 'Could not load your account.',
    };
  }
}
