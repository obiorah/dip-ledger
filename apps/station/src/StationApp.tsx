import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { watchForRevocation, type StaffSession, type StationApi } from './api';
import type { DeviceStore } from './device-store';
import { useIdleLock } from './idle';
import { ChangePinScreen } from './screens/ChangePinScreen';
import { HomeScreen } from './screens/HomeScreen';
import { JoinScreen } from './screens/JoinScreen';
import { NeedsAttentionScreen } from './screens/NeedsAttentionScreen';
import { PumpsScreen } from './screens/PumpsScreen';
import { LockScreen } from './screens/LockScreen';
import { RegisterScreen, type QrScanner } from './screens/RegisterScreen';
import { RemovedScreen } from './screens/RemovedScreen';
import { SignInScreen } from './screens/SignInScreen';
import type { LocalSync, SyncSnapshot } from './sync/local-sync';
import { Screen } from './ui';

// The station app shell: register the device once (DEV-01), then staff sign in with their PIN
// (PLT-05), change a reset PIN (PLT-06), lock when idle and hand over (PLT-07). A removed device
// wipes itself (DEV-02). While someone is signed in the device syncs its local database (DEV-03).

export interface StationServices {
  api: StationApi;
  store: DeviceStore;
  Scanner: QrScanner;
  /** DEV-03: the on-device database. Optional so screens can be previewed without one. */
  local?: LocalSync;
  now?: () => number;
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'register' }
  | { kind: 'removed'; tenantName: string }
  | { kind: 'sign-in'; device: RegisteredDevice }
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
  Scanner,
  local,
  now = Date.now,
}: StationServices) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [sync, setSync] = useState<SyncSnapshot | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const wiping = useRef(false);

  // DEV-02: the API answers DEVICE_REVOKED to any call from a removed device. Forget the
  // registration (the credential in secure storage) and every signed-in session, then say why.
  const api = useMemo(
    () =>
      watchForRevocation(rawApi, () => {
        void store.clear();
        // Then the local database: one last upload with the device credential (the server keeps
        // what was made before removal for a manager), then every local table is deleted.
        const current = phaseRef.current;
        if (local && !wiping.current) {
          wiping.current = true;
          void local
            .wipe('device' in current ? current.device : null)
            .finally(() => (wiping.current = false));
        }
        setPhase((latest) => ({
          kind: 'removed',
          tenantName: 'device' in latest ? latest.device.tenantName : 'the business',
        }));
      }),
    [rawApi, store, local],
  );

  // DEV-03: sync as whoever is signed in. Locking keeps the session, so sync carries on; signing
  // out stops it, and queued changes wait on the device for the next person.
  const signedInAs = phase.kind === 'locked' || isOpen(phase) ? phase : null;
  const signedInRef = useRef(signedInAs);
  signedInRef.current = signedInAs;
  // Reconnect only when the session changes, not on every phase change.
  const syncToken = signedInAs?.session.token ?? null;
  useEffect(() => {
    const current = signedInRef.current;
    if (!local || !syncToken || !current) return;
    void local.connect(current.device, current.session).catch(() => undefined);
    return () => {
      void local.disconnect().catch(() => undefined);
    };
  }, [local, syncToken]);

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
    void api.signOut(session.token);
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
            onSyncNow={async () => (local ? local.syncNow() : 'failed')}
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
              void api.signOut(phase.session.token);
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
