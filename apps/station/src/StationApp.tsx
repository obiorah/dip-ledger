import { useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { watchForRevocation, type StaffSession, type StationApi } from './api';
import type { DeviceStore } from './device-store';
import { useIdleLock } from './idle';
import { ChangePinScreen } from './screens/ChangePinScreen';
import { HomeScreen } from './screens/HomeScreen';
import { JoinScreen } from './screens/JoinScreen';
import { LockScreen } from './screens/LockScreen';
import { RegisterScreen, type QrScanner } from './screens/RegisterScreen';
import { RemovedScreen } from './screens/RemovedScreen';
import { SignInScreen } from './screens/SignInScreen';
import { Screen } from './ui';

// The station app shell: register the device once (DEV-01), then staff sign in with their PIN
// (PLT-05), change a reset PIN (PLT-06), lock when idle and hand over (PLT-07). A removed device
// wipes itself (DEV-02).

export interface StationServices {
  api: StationApi;
  store: DeviceStore;
  Scanner: QrScanner;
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
  | { kind: 'locked'; device: RegisteredDevice; session: StaffSession };

export function StationApp({ api: rawApi, store, Scanner, now = Date.now }: StationServices) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  // DEV-02: the API answers DEVICE_REVOKED to any call from a removed device. Forget the
  // registration (the credential in secure storage) and every signed-in session, then say why.
  const api = useMemo(
    () =>
      watchForRevocation(rawApi, () => {
        void store.clear();
        // TODO(DEV-03): also clear the local PowerSync database once the app keeps tenant data.
        setPhase((current) => ({
          kind: 'removed',
          tenantName: 'device' in current ? current.device.tenantName : 'the business',
        }));
      }),
    [rawApi, store],
  );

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
    setPhase((current) => (current.kind === 'home' ? { ...current, kind: 'locked' } : current));
  }, []);

  const touched = useIdleLock(
    phase.kind === 'home',
    phase.kind === 'home' ? phase.session.idleMinutes : 5,
    lock,
    now,
  );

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
            onLock={lock}
            onSwitchUser={() => signOut(phase.device, phase.session)}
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
