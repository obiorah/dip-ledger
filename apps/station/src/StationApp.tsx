import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { DEVICE_REVOKED, type RegisteredDevice } from '@dip-ledger/contracts';
import {
  messageFor,
  watchForRevocation,
  type StaffSession,
  type StationApi,
  type SyncRefusals,
} from './api';
import type { DeviceStore } from './device-store';
import { useIdleLock } from './idle';
import { createStaffSignIn, isOfflineSession, signInRefused } from './offline-sign-in';
import { ChangePinScreen } from './screens/ChangePinScreen';
import { HomeScreen } from './screens/HomeScreen';
import { JoinScreen } from './screens/JoinScreen';
import { NeedsAttentionScreen } from './screens/NeedsAttentionScreen';
import { PumpsScreen } from './screens/PumpsScreen';
import { LockScreen } from './screens/LockScreen';
import { RegisterScreen, type QrScanner } from './screens/RegisterScreen';
import { RemovedScreen } from './screens/RemovedScreen';
import { SignInScreen } from './screens/SignInScreen';
import { memoryStaffVault, type StaffVault } from './staff-vault';
import type { LocalSync, SyncSnapshot } from './sync/local-sync';
import type { SyncResult } from './sync/sync-now';
import { Screen } from './ui';

// The station app shell: register the device once (DEV-01), then staff sign in with their PIN
// (PLT-05), change a reset PIN (PLT-06), lock when idle and hand over (PLT-07). A removed device
// wipes itself (DEV-02). While someone is signed in the device syncs its local database (DEV-03).
// Without a connection staff still sign in and unlock, and the server confirms it later (DEV-07).

/** DEV-07: how long after a failed try an offline sign-in is tried with the server again. */
export const RESUME_AFTER_MS = 15_000;

export interface StationServices {
  api: StationApi;
  store: DeviceStore;
  /** DEV-07: what is kept to check PINs offline. Without one it lasts only until a restart. */
  vault?: StaffVault;
  Scanner: QrScanner;
  /** DEV-03: the on-device database. Optional so screens can be previewed without one. */
  local?: LocalSync;
  /** PLT-10, DEV-02: 401 answers to the sync calls `local` makes. */
  syncRefusals?: SyncRefusals;
  now?: () => number;
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'register' }
  | { kind: 'removed'; tenantName: string }
  | { kind: 'sign-in'; device: RegisteredDevice; notice?: string }
  | { kind: 'join'; device: RegisteredDevice }
  | { kind: 'change-pin'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'home'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'attention'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'pumps'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'locked'; device: RegisteredDevice; session: StaffSession };

/** A signed-in person's screen is showing: the idle lock applies (PLT-07). */
function isOpen(phase: Phase): phase is Extract<Phase, { kind: 'home' | 'attention' | 'pumps' }> {
  return phase.kind === 'home' || phase.kind === 'attention' || phase.kind === 'pumps';
}

export function StationApp({
  api: rawApi,
  store,
  vault: givenVault,
  Scanner,
  local,
  syncRefusals,
  now = Date.now,
}: StationServices) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [sync, setSync] = useState<SyncSnapshot | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const wiping = useRef(false);

  const vault = useMemo(() => givenVault ?? memoryStaffVault(), [givenVault]);

  // DEV-02: the API answers DEVICE_REVOKED to any call from a removed device. Forget the
  // registration (the credential in secure storage), every signed-in session and every PIN kept for
  // offline use, then say why.
  const onRemoved = useCallback(() => {
    void store.clear();
    void vault.clear();
    // Then the local database: one last upload with the device credential (the server keeps
    // what was made before removal for a manager), then every local table is deleted.
    const current = phaseRef.current;
    if (local && !wiping.current && 'device' in current) {
      wiping.current = true;
      void local.wipe(current.device).finally(() => (wiping.current = false));
    }
    setPhase((latest) =>
      latest.kind === 'removed'
        ? latest
        : {
            kind: 'removed',
            tenantName: 'device' in latest ? latest.device.tenantName : 'the business',
          },
    );
  }, [store, vault, local]);
  const staff = useMemo(
    () =>
      createStaffSignIn(watchForRevocation(rawApi, onRemoved), vault, async (userId) =>
        local ? local.isDeactivated(userId) : false,
      ),
    [rawApi, onRemoved, vault, local],
  );
  const api = staff.api;

  /** DEV-06: a "Sync now" pressed while signed in offline, waiting for the server session. */
  const syncOnConnect = useRef<((result: Promise<SyncResult>) => void) | null>(null);
  /** DEV-07: tries an offline sign-in with the server now; whether it was accepted. */
  const resumeNow = useRef<(() => Promise<boolean>) | null>(null);

  // DEV-03: sync as whoever is signed in. Locking keeps the session, so sync carries on; signing
  // out stops it, and queued changes wait on the device for the next person.
  const signedInAs = phase.kind === 'locked' || isOpen(phase) ? phase : null;
  const signedInRef = useRef(signedInAs);
  signedInRef.current = signedInAs;
  // Reconnect only when the session changes, not on every phase change.
  // DEV-07: signed in offline there is no token yet; saving works and sync starts once there is.
  const syncToken = signedInAs?.session.token || null;
  useEffect(() => {
    const current = signedInRef.current;
    if (!local || !syncToken || !current) return;
    void local.connect(current.device, current.session).catch(() => undefined);
    syncOnConnect.current?.(local.syncNow());
    syncOnConnect.current = null;
    return () => {
      void local.disconnect().catch(() => undefined);
    };
  }, [local, syncToken]);

  // DEV-07: signed in offline. Repeat the sign-in with the server until it answers, so sync can start.
  // A refusal (PIN reset, person deactivated or locked) signs them out; what they recorded stays and
  // uploads with the next person, in their name.
  const offlineSession =
    signedInAs && isOfflineSession(signedInAs.session) ? signedInAs.session : null;
  useEffect(() => {
    if (!offlineSession) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let trying: Promise<boolean> | null = null;
    const again = () => {
      timer = setTimeout(() => void attempt(), RESUME_AFTER_MS);
      return false;
    };
    // One try at a time: "Sync now" joins one under way, so the server never makes two sessions.
    const attempt = () => {
      clearTimeout(timer);
      trying ??= tryOnce().finally(() => (trying = null));
      return trying;
    };
    const tryOnce = async (): Promise<boolean> => {
      try {
        const fresh = await staff.resume();
        if (!fresh) return false;
        if (!live) {
          void rawApi.signOut(fresh.token);
          return false;
        }
        setPhase((current) => {
          if (!('session' in current) || current.session !== offlineSession) return current;
          return fresh.mustChangePin && current.kind !== 'locked'
            ? { kind: 'change-pin', device: current.device, session: fresh }
            : { ...current, session: fresh };
        });
        return true;
      } catch (error) {
        if (!live) return false;
        if (!signInRefused(error)) return again();
        setPhase((current) =>
          'session' in current && current.session === offlineSession
            ? {
                kind: 'sign-in',
                device: current.device,
                notice: `You were signed out when the connection came back. ${messageFor(error)}`,
              }
            : current,
        );
        return false;
      }
    };
    again();
    resumeNow.current = attempt;
    return () => {
      live = false;
      resumeNow.current = null;
      clearTimeout(timer);
    };
  }, [offlineSession, staff, rawApi]);

  // DEV-06 / DEV-07: signed in offline, "Sync now" first repeats the sign-in with the server instead of
  // waiting for the next automatic try, then syncs with the session it gets.
  const syncNow = async (): Promise<SyncResult> => {
    if (!local) return 'failed';
    if (!resumeNow.current) return local.syncNow();
    const synced = new Promise<SyncResult>((resolve) => (syncOnConnect.current = resolve));
    if (await resumeNow.current()) return synced;
    syncOnConnect.current = null;
    return 'failed';
  };

  // Sync learns that a session ended (PLT-10) or the device was removed (DEV-02) before any screen
  // makes a call. A session that ran out only locks; one the server ended early signs out, and that
  // person must sign in with a connection before they can work offline again.
  useEffect(
    () =>
      syncRefusals?.listen(({ error, token }) => {
        if (error.code === DEVICE_REVOKED) return onRemoved();
        const current = phaseRef.current;
        if (!('session' in current) || !token || current.session.token !== token) return;
        if (Date.parse(current.session.expiresAt) <= now()) {
          if (current.kind !== 'locked' && current.kind !== 'change-pin') {
            setPhase({ ...current, kind: 'locked' });
          }
          return;
        }
        void staff.forget(current.session.staffNumber);
        setPhase({
          kind: 'sign-in',
          device: current.device,
          notice: 'Your session was ended. Sign in again.',
        });
      }),
    [syncRefusals, onRemoved, staff, now],
  );

  useEffect(() => (local ? local.watch(setSync) : undefined), [local]);

  useEffect(() => {
    let live = true;
    void store.load().then((device) => {
      if (live) setPhase(device ? { kind: 'sign-in', device } : { kind: 'register' });
    });
    return () => {
      live = false;
    };
  }, [store]);

  const lock = useCallback(() => {
    setPhase((current) => (isOpen(current) ? { ...current, kind: 'locked' } : current));
  }, []);

  const active = isOpen(phase);
  const touched = useIdleLock(active, isOpen(phase) ? phase.session.idleMinutes : 5, lock, now);

  const signedIn = (device: RegisteredDevice, session: StaffSession) =>
    setPhase({ kind: session.mustChangePin ? 'change-pin' : 'home', device, session });

  const signOut = (device: RegisteredDevice, session: StaffSession) => {
    staff.signedOut();
    if (!isOfflineSession(session)) void api.signOut(session.token);
    setPhase({ kind: 'sign-in', device });
  };

  const screen = (() => {
    switch (phase.kind) {
      case 'loading':
        return (
          <Screen title="Dip Ledger" subtitle="Starting…">
            {null}
          </Screen>
        );
      case 'register':
        return (
          <RegisterScreen
            api={api}
            Scanner={Scanner}
            onRegistered={async (device) => {
              await store.save(device);
              setPhase({ kind: 'sign-in', device });
            }}
          />
        );
      case 'removed':
        return (
          <RemovedScreen
            tenantName={phase.tenantName}
            onRegisterAgain={() => setPhase({ kind: 'register' })}
          />
        );
      case 'sign-in':
        return (
          <SignInScreen
            api={api}
            device={phase.device}
            notice={phase.notice}
            onSignedIn={(session) => signedIn(phase.device, session)}
            onJoin={() => setPhase({ kind: 'join', device: phase.device })}
          />
        );
      case 'join':
        return (
          <JoinScreen
            api={api}
            device={phase.device}
            onJoined={(session) => signedIn(phase.device, session)}
            onCancel={() => setPhase({ kind: 'sign-in', device: phase.device })}
          />
        );
      case 'change-pin':
        return (
          <ChangePinScreen
            api={api}
            session={phase.session}
            onChanged={() => setPhase({ ...phase, kind: 'home' })}
            onCancel={() => signOut(phase.device, phase.session)}
          />
        );
      case 'home':
        return (
          <HomeScreen
            device={phase.device}
            session={phase.session}
            sync={local ? sync : null}
            onLock={lock}
            onSwitchUser={() => signOut(phase.device, phase.session)}
            onSyncNow={syncNow}
            onNeedsAttention={() => setPhase({ ...phase, kind: 'attention' })}
            onPumps={() => setPhase({ ...phase, kind: 'pumps' })}
            now={now}
          />
        );
      case 'attention':
        return (
          <NeedsAttentionScreen
            items={sync?.attention ?? []}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'pumps':
        return (
          <PumpsScreen
            pumps={sync?.pumps ?? []}
            mayChange={phase.session.permissions?.includes('pump.service.set') ?? false}
            onChange={async (pump, outOfService, reason) => {
              if (!local) throw new Error('This device has no local database.');
              await local.save(
                'pump_service_events',
                { pump_id: pump.id, out_of_service: outOfService ? 1 : 0, reason },
                phase.session.userId,
              );
            }}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'locked':
        return (
          <LockScreen
            api={api}
            device={phase.device}
            session={phase.session}
            onUnlocked={(fresh) => {
              if (!isOfflineSession(phase.session)) void api.signOut(phase.session.token);
              signedIn(phase.device, fresh);
            }}
            onSwitchUser={() => signOut(phase.device, phase.session)}
          />
        );
    }
  })();

  return (
    <View
      style={{ flex: 1 }}
      // Every touch anywhere restarts the idle timer, without taking the touch from the screen.
      onStartShouldSetResponderCapture={() => {
        touched();
        return false;
      }}
    >
      {screen}
    </View>
  );
}
