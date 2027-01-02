import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BackHandler, View } from 'react-native';
import { DEVICE_REVOKED, type RegisteredDevice } from '@dip-ledger/contracts';
import {
  ApiError,
  messageFor,
  NetworkError,
  serverUnreachable,
  watchForRevocation,
  type StaffSession,
  type StationApi,
  type SyncRefusals,
} from './api';
import type { DeviceStore } from './device-store';
import { t, type StringKey } from './i18n';
import { useIdleLock } from './idle';
import { useLastSeen } from './last-seen';
import {
  correctedTime,
  terminalTotalsSettled,
  tradingDayOf,
  type Permission,
} from '@dip-ledger/domain';
import {
  createStaffSignIn,
  isOfflineSession,
  sameRights,
  SessionOverError,
  signInRefused,
} from './offline-sign-in';
import { usePriceClock } from './price-clock';
import { varianceText } from './screens/CashFigures';
import { ChangePinScreen } from './screens/ChangePinScreen';
import { type ShiftCount } from './screens/CloseShiftScreen';
import { HomeScreen } from './screens/HomeScreen';
import { OpenShiftScreen } from './screens/OpenShiftScreen';
import { PriceReadingsScreen, ReadingsDue } from './screens/PriceReadingsScreen';
import { PumpTestsScreen } from './screens/PumpTestsScreen';
import { SalesScreen } from './screens/SalesScreen';
import { SellScreen } from './screens/SellScreen';
import { ShiftReportScreen } from './screens/ShiftReportScreen';
import { ShiftSalesScreen } from './screens/ShiftSalesScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { ShiftReportsScreen } from './screens/ShiftReportsScreen';
import { ShiftsScreen } from './screens/ShiftsScreen';
import { ShiftScreen, shiftChip } from './screens/ShiftScreen';
import { NotificationsScreen, targetOf, type InboxTarget } from './screens/NotificationsScreen';
import { reportsOf } from './error-reports';
import { tellSaved } from './speed';
import { JoinScreen } from './screens/JoinScreen';
import { NeedsAttentionScreen } from './screens/NeedsAttentionScreen';
import { visibleAttention } from './sync/attention-filter';
import { PumpsScreen } from './screens/PumpsScreen';
import { LockScreen } from './screens/LockScreen';
import { RegisterScreen, type QrScanner } from './screens/RegisterScreen';
import { RemovedScreen } from './screens/RemovedScreen';
import { SignInScreen, type SignInNoticeTone } from './screens/SignInScreen';
import type { PushMessages } from './push';
import { reportFileName, reportHtml } from './report-pdf';
import { memoryStaffVault, type StaffVault } from './staff-vault';
import {
  EMPTY_SNAPSHOT,
  type LocalSync,
  type SaveValues,
  type SyncSnapshot,
} from './sync/local-sync';
import type { InboxItem } from './sync/notifications';
import {
  pastDay,
  shiftCard,
  type CardReport,
  type PastDay,
  type ReportState,
} from './sync/reports';
import { priceChanges, sellingShifts, varianceStep, type ShiftState } from './sync/shifts';
import type { SyncResult } from './sync/sync-now';
import {
  BottomBar,
  BarBelowProvider,
  MessageHost,
  pressBack,
  Screen,
  showMessage,
  StatusBarCover,
  useKeyboardOpen,
} from './ui';
import { barItems, type BarKey } from './bar';
import { AnnouncementLine, ReadOnlyNotice, ReadOnlyScreen } from './FromDipLedger';
import { NotInPlanNotice, NotInPlanScreen } from './plan';
import { announcementFor, inPlan } from './sync/from-dip-ledger';
import { needsYou, type NeedItem } from './sync/needs-you';
import { todaySoFar } from './sync/today';
import { fetchLogo } from './till/logo';
import { loadPrinter, type ReceiptPrinter } from './till/printer';
import { PrinterScreen } from './till/PrinterScreen';
import { printableReport } from './report-print';
import { BarcodeScanner } from './till/BarcodeScanner';
import { TillApp } from './till/TillApp';
import { countOn, ForecourtCloseShift } from './till/forecourt';
import { DipsScreen, openingDipsDue } from './wet-stock/DipsScreen';
import { useWetStock } from './wet-stock/wet-stock-store';
import { ExpenseScreen } from './expenses/ExpenseScreen';
import { shiftCashOut, tillCashOut, useExpenses } from './expenses/expense-store';
import { DeliveryScreen } from './wet-stock/DeliveryScreen';
import { confirmDelivery, startDelivery } from './wet-stock/delivery-saves';
import { TransferScreen, transfersToReceive } from './wet-stock/TransferScreen';
import { recordArrival, sendTransfer } from './wet-stock/transfer-saves';
import { ReceiveScreen } from './stock/ReceiveScreen';
import { receiptWaits, saveReceipt } from './stock/receive-saves';
import { CountScreen } from './stock/CountScreen';
import { drumOpeningRow, OpenDrumScreen } from './stock/OpenDrumScreen';
import { WriteOffScreen, writeOffRow } from './stock/WriteOffScreen';
import {
  StockTransferScreen,
  stockArrivalRow,
  stockTransferRow,
  transfersArriving,
} from './stock/StockTransferScreen';
import { saveCountEntry } from './stock/count-saves';
import { useStock } from './stock/stock-store';
import { usePhotos, type TakenPhoto } from './photos/photo-store';
import { PhotoNotice } from './photos/PhotoNotice';
import { walkthroughCards } from './walkthrough/cards';
import type { WalkthroughSeen } from './walkthrough/seen';
import { WalkthroughScreen } from './walkthrough/WalkthroughScreen';

// The station app shell: register the device once (DEV-01), then staff sign in with their PIN
// (PLT-05), change a reset PIN (PLT-06), lock when idle and hand over (PLT-07). A removed device
// wipes itself (DEV-02). While someone is signed in the device syncs its local database (DEV-03).
// Without a connection staff still sign in and unlock, and the server confirms it later (DEV-07).

/** DEV-07: how long after a failed try an offline sign-in is tried with the server again. */
export const RESUME_AFTER_MS = 15_000;

/** NOT-01: how long after a failed try push messages are asked for again. */
export const PUSH_AGAIN_MS = 60_000;

/** PLT-07: how long a sign-out at shift close waits for the closing to upload. */
export const SEND_CLOSING_MS = 5_000;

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
  /** SHF-15: makes a PDF of a page and offers it to other apps. Without one, reports only show. */
  sharePdf?: (html: string, title: string, fileName?: string) => Promise<void>;
  /** SHF-15: the Bluetooth printer, loaded only when used; null when this app build lacks it. */
  printer?: ReceiptPrinter | null;
  /** NOT-01: push messages. Without it the inbox still works. */
  push?: PushMessages;
  /** ONB-07: who has seen the walkthrough here. Without it, it opens only from Settings. */
  walkthrough?: WalkthroughSeen;
  now?: () => number;
  /** NFR-16: the first screen is ready (the device record is read), so the splash can go. */
  onReady?: () => void;
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'register' }
  | { kind: 'removed'; tenantName: string }
  | { kind: 'sign-in'; device: RegisteredDevice; notice?: string; noticeTone?: SignInNoticeTone }
  | { kind: 'join'; device: RegisteredDevice }
  | { kind: 'change-pin'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'home'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'attention'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'pumps'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'shifts'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'open-shift'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'sell'; device: RegisteredDevice; session: StaffSession }
  | {
      kind: 'sales';
      device: RegisteredDevice;
      session: StaffSession;
      shiftId: string;
      /** Opened from Home's shift card or the shift screen, so Back goes there rather than to the shifts. */
      from?: 'home' | 'shift';
      /** With `from: 'shift'`: where the shift screen's Back leads. */
      shiftFrom?: 'home';
    }
  | {
      kind: 'close-shift';
      device: RegisteredDevice;
      session: StaffSession;
      shiftId: string;
      from?: 'home' | 'shift';
      shiftFrom?: 'home';
    }
  | {
      /** NFR-16: one shift, open or waiting for its cash to be decided (SHF-11, SHF-12, SHF-15). */
      kind: 'shift';
      device: RegisteredDevice;
      session: StaffSession;
      shiftId: string;
      /** NOT-01: opened from Home or a tapped alert, so Back goes home rather than to the shifts. */
      from?: 'home';
    }
  | {
      kind: 'price-readings';
      device: RegisteredDevice;
      session: StaffSession;
      shiftId: string;
      /** Where saving leads. */
      from: 'home' | 'sell' | 'shifts' | 'close-shift' | 'shift';
    }
  | { kind: 'pump-tests'; device: RegisteredDevice; session: StaffSession }
  /** WET-01, WET-02: the station's tanks and their dips. */
  | { kind: 'dips'; device: RegisteredDevice; session: StaffSession }
  /** WET-03 to WET-05: receiving a truck's delivery. */
  | { kind: 'deliveries'; device: RegisteredDevice; session: StaffSession }
  /** WET-13: transfers between tanks, here or to another station. */
  | { kind: 'transfers'; device: RegisteredDevice; session: StaffSession }
  /** INV-03, INV-04: the shop's goods received, against an order or without one. */
  | { kind: 'receive'; device: RegisteredDevice; session: StaffSession }
  /** INV-05, INV-06: counting the shop's stock, blind. */
  | { kind: 'count'; device: RegisteredDevice; session: StaffSession }
  /** INV-07: writing off shop stock, with a reason and an optional photo. */
  | { kind: 'write-off'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'open-drum'; device: RegisteredDevice; session: StaffSession }
  /** INV-10: shop stock sent to another station, or arrived from one. */
  | { kind: 'shop-transfer'; device: RegisteredDevice; session: StaffSession }
  /** EXP1-01 to EXP1-06: the station's expenses. */
  | { kind: 'expenses'; device: RegisteredDevice; session: StaffSession }
  /** SHF-13, SHF-15. Without a day, today's. */
  | {
      kind: 'reports';
      device: RegisteredDevice;
      session: StaffSession;
      day?: string;
      /** The bottom bar's Reports (a screen of the bar), or Shifts' link (Back leads there). */
      from?: 'home';
    }
  | {
      kind: 'report';
      device: RegisteredDevice;
      session: StaffSession;
      day: string;
      shiftId: string;
      /** Shifts' Closed (Back goes there), or the bar's Reports (Back goes there, and from there home). */
      from?: 'shifts' | 'home';
      /** ADR 0011: a shift of an older day, read from the server; for reading only. */
      past?: PastDay;
    }
  | {
      /**
       * SHF-15: a reported shift's sales, for reading. A waiting shift's come from the phone (offline
       * too); a closed shift's are read from the server with the person's own sign-in (ADR 0011).
       */
      kind: 'report-sales';
      device: RegisteredDevice;
      session: StaffSession;
      shiftId: string;
      /** The report Back returns to. */
      back: Extract<Phase, { kind: 'report' }>;
    }
  | {
      /** SHF-15: no printer was chosen on this phone yet; Back returns to the shift or its report. */
      kind: 'printer';
      device: RegisteredDevice;
      session: StaffSession;
      back: Extract<Phase, { kind: 'report' | 'shift' }>;
    }
  | { kind: 'notifications'; device: RegisteredDevice; session: StaffSession }
  /** NFR-16: the home's settings button. */
  | { kind: 'settings'; device: RegisteredDevice; session: StaffSession }
  /** ONB-07: the walkthrough, opened again from Settings. */
  | { kind: 'walkthrough'; device: RegisteredDevice; session: StaffSession }
  /** PLT-07: an attendant closed their shift; it uploads, then they are signed out. */
  | { kind: 'ending'; device: RegisteredDevice; session: StaffSession }
  | { kind: 'locked'; device: RegisteredDevice; session: StaffSession }
  /** POS-12: with a shift, the attendant's forecourt till of that shift. */
  | { kind: 'till'; device: RegisteredDevice; session: StaffSession; shiftId?: string };

const OPEN_KINDS = [
  'home',
  'attention',
  'pumps',
  'shifts',
  'open-shift',
  'sell',
  'sales',
  'close-shift',
  'shift',
  'price-readings',
  'pump-tests',
  'reports',
  'report',
  'report-sales',
  'printer',
  'notifications',
  'settings',
  'walkthrough',
  'till',
  'dips',
  'deliveries',
  'transfers',
  'receive',
  'count',
  'write-off',
  'open-drum',
  'shop-transfer',
  'expenses',
] as const;
/** Screens with something half entered: a tapped push message waits until the person leaves them. */
const FORMS: readonly string[] = [
  'open-shift',
  'sell',
  'close-shift',
  'shift',
  'price-readings',
  'pump-tests',
  'till',
  'dips',
  'deliveries',
  'transfers',
  'receive',
  'count',
  'write-off',
  'open-drum',
  'shop-transfer',
  'expenses',
];
type OpenKind = (typeof OPEN_KINDS)[number];

/** A signed-in person's screen is showing: the idle lock applies (PLT-07). */
function isOpen(phase: Phase): phase is Extract<Phase, { kind: OpenKind }> {
  return (OPEN_KINDS as readonly string[]).includes(phase.kind);
}

/**
 * Who manages this station's shifts: they see every shift here and approve voids (SHF-06). Attendants
 * hold the shift permissions too, for their own records, so those can't tell the two apart.
 */
const MANAGES_SHIFTS: Permission = 'shift.variance.approve.tier1';

function may(session: StaffSession, permission: Permission): boolean {
  return session.permissions?.includes(permission) ?? false;
}

/** ROLE-05: a person's own shift can always be closed, also when the right was taken away since. */
const mayClose = (session: StaffSession, shift: ShiftState) =>
  may(session, 'shift.close') || shift.attendantId === session.userId;

/** BR-SUB-03: who can pay, and so is told to, rather than whom to call. */
const pays = (session: StaffSession) => may(session, 'subscription.manage');

/**
 * SHF-15: who reads a shift's sales after it stops being open: a manager or owner. A storekeeper's
 * report grant is for stock only (stock_only), so it covers no sales; the server checks it again.
 */
function seesSales(session: StaffSession): boolean {
  return may(session, MANAGES_SHIFTS) && may(session, 'reports.station.view');
}

export function StationApp({
  api: rawApi,
  store,
  vault: givenVault,
  Scanner,
  local,
  syncRefusals,
  sharePdf,
  printer,
  push,
  walkthrough,
  now = Date.now,
  onReady,
}: StationServices) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  // Android's Back key goes back a screen, as the screen's own Back button does (ui.tsx). It never
  // closes the app: that would lose the session and anything half entered on a shared device.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      pressBack();
      return true;
    });
    return () => sub.remove();
  }, []);
  const [sync, setSync] = useState<SyncSnapshot | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const wiping = useRef(false);

  const vault = useMemo(() => givenVault ?? memoryStaffVault(), [givenVault]);
  // DEV-07: keeps the latest time the clock has shown, so setting it back cannot stretch the 72 hours.
  useLastSeen(vault, now);

  // DEV-02: the API answers DEVICE_REVOKED to any call from a removed device. Forget the
  // registration (the credential in secure storage), every signed-in session and every PIN kept for
  // offline use, then say why.
  const onRemoved = useCallback(() => {
    void store.clear();
    void vault.clear();
    void walkthrough?.clear();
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
  }, [store, vault, local, walkthrough]);
  const staff = useMemo(
    () =>
      createStaffSignIn(
        watchForRevocation(rawApi, onRemoved),
        vault,
        async (userId) => (local ? local.isDeactivated(userId) : false),
        // DEV-07: the 72 hours are counted on the same clock as the rest of the app.
        undefined,
        now,
      ),
    [rawApi, onRemoved, vault, local, now],
  );
  const api = staff.api;

  /** DEV-06: a "Sync now" pressed while signed in offline, waiting for the server session. */
  const syncOnConnect = useRef<((result: Promise<SyncResult>) => void) | null>(null);
  /** DEV-07: tries an offline sign-in with the server now; whether it was accepted. */
  const resumeNow = useRef<(() => Promise<boolean>) | null>(null);

  // DEV-03: sync as whoever is signed in. Locking keeps the session, so sync carries on; signing
  // out stops it, and queued changes wait on the device for the next person.
  const signedInAs =
    phase.kind === 'locked' || phase.kind === 'ending' || isOpen(phase) ? phase : null;
  const signedInRef = useRef(signedInAs);
  signedInRef.current = signedInAs;

  // ADR 0011: older days of Shift reports read from the server, kept in memory only, for the last
  // few days looked at. Forgotten when the app locks or someone else signs in.
  const pastDays = useRef(new Map<string, PastDay>());
  const readerId = phase.kind === 'locked' || !signedInAs ? null : signedInAs.session.userId;
  useEffect(() => {
    pastDays.current.clear();
  }, [readerId]);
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

  // DEV-06 (ADR 0010): while nobody is signed in, what is queued still goes up, with the device
  // credential, now and every minute, while Android keeps the app running. Signing in stops it.
  const signedOutDevice =
    phase.kind === 'sign-in' || phase.kind === 'join' ? phase.device.credential : null;
  useEffect(() => {
    const current = phaseRef.current;
    if (!local || !signedOutDevice || !('device' in current)) return;
    return local.uploadWhileSignedOut(current.device, onRemoved);
  }, [local, signedOutDevice, onRemoved]);

  // NOT-01 / NOT-07: once signed in with the server, this device gets that person's push messages. The server
  // stops them at sign-out and when someone else signs in.
  /**
   * The sign-out of the session an unlock replaced. The server drops this device's push address at a
   * sign-out, so the new session registers it only after that has landed, or the idle lock would cost it.
   */
  const ending = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (!push || !syncToken) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        await ending.current;
        const address = await push.address();
        if (live && address) await api.pushOn(syncToken, address);
      } catch (error) {
        // Never in the way of the work: without push the inbox still has everything.
        if (!(error instanceof ApiError) || serverUnreachable(error)) {
          if (live) timer = setTimeout(() => void ask(), PUSH_AGAIN_MS);
        }
      }
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [push, api, syncToken]);

  /** NOT-01: the notification of a tapped push message, until its screen can open. */
  const [tapped, setTapped] = useState<string | null>(null);
  const keyboardOpen = useKeyboardOpen();
  useEffect(() => push?.onTapped(setTapped), [push]);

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
        if (error instanceof SessionOverError) {
          setPhase((current) =>
            isOpen(current) && current.session === offlineSession
              ? { ...current, kind: 'locked' }
              : current,
          );
          return false;
        }
        if (!signInRefused(error)) return again();
        setPhase((current) =>
          'session' in current && current.session === offlineSession
            ? {
                kind: 'sign-in',
                device: current.device,
                notice: t('signIn.outOnReconnect', { why: messageFor(error) }),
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
          notice: t('signIn.sessionEnded'),
        });
      }),
    [syncRefusals, onRemoved, staff, now],
  );

  // ROLE-05: what people may do here changes at the next sync, for the offline PIN and for whoever is signed in.
  useEffect(
    () =>
      local?.onPeople?.(async (people, askedAt) => {
        const current = phaseRef.current;
        if (!('device' in current)) return;
        await staff.update(current.device.credential, people, askedAt);
        const latest = phaseRef.current;
        if (!('session' in latest)) return;
        const { device, session } = latest;
        const person = people.find(({ userId }) => userId === session.userId);
        if (!person?.maySignIn) {
          // What they have open is finished by a manager; what they recorded uploads with the next person.
          void rawApi.signOut(session.token).catch(() => undefined);
          staff.signedOut();
          return setPhase({ kind: 'sign-in', device, notice: t('signIn.noRoleHere') });
        }
        const { name, permissions } = person;
        if (session.name === name && sameRights(session.permissions, permissions)) return;
        setPhase((now) =>
          'session' in now && now.session.userId === person.userId
            ? { ...now, session: { ...now.session, name, permissions } }
            : now,
        );
      }),
    [local, staff, rawApi],
  );

  useEffect(() => (local ? local.watch(setSync) : undefined), [local]);

  // NFR-13: an error report names the business by its random id, and nobody.
  const tenantId = 'device' in phase ? phase.device.tenantId : null;
  useEffect(() => reportsOf(tenantId), [tenantId]);

  const ready = phase.kind !== 'loading';
  useEffect(() => {
    if (ready) onReady?.();
  }, [ready, onReady]);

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

  // PLT-05: a session ends 12 hours after the PIN sign-in, online or not. The phone locks; nothing recorded
  // is lost, and it uploads after the next PIN.
  const sessionEnds = isOpen(phase) ? Date.parse(phase.session.expiresAt) : NaN;
  useEffect(() => {
    if (!Number.isFinite(sessionEnds)) return;
    // setTimeout fires at once past 2^31-1 ms; a session is never that long, but a bad value must not lock.
    const timer = setTimeout(lock, Math.min(Math.max(0, sessionEnds - now()), 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [sessionEnds, lock, now]);

  const signedIn = (device: RegisteredDevice, session: StaffSession) =>
    setPhase({
      kind: session.mustChangePin || session.pinTooSimple ? 'change-pin' : 'home',
      device,
      session,
    });

  const signOut = (
    device: RegisteredDevice,
    session: StaffSession,
    notice?: string,
    noticeTone?: SignInNoticeTone,
  ) => {
    staff.signedOut();
    if (!isOfflineSession(session)) void api.signOut(session.token);
    setPhase({ kind: 'sign-in', device, notice, noticeTone });
  };

  /** DEV-03: saves on the device, or says why not; the screen that was saving shows it. */
  const save = async (table: string, values: SaveValues, session: StaffSession) => {
    if (!local) throw new Error(t('common.noDatabase'));
    const startedAt = Date.now();
    const id = await local.save(table, values, session.userId);
    tellSaved(table, startedAt);
    return id;
  };
  const data = sync ?? EMPTY_SNAPSHOT;
  // BIL-08: what the plan lacks is not offered. What is open can be finished, and what was recorded read.
  const plan = {
    fuel: inPlan(data.features, 'forecourt.shifts'),
    shop: inPlan(data.features, 'mart.pos'),
    /** The plan has no shifts any more, but there are some on this phone. */
    hadFuel:
      !inPlan(data.features, 'forecourt.shifts') && data.shifts.length + data.reports.length > 0,
  };
  const ownShifts = (session: StaffSession) =>
    data.shifts.filter((shift) => shift.status === 'open' && shift.attendantId === session.userId);
  const fuelNotice = (session: StaffSession) => (
    <NotInPlanNotice feature="forecourt.shifts" owner={pays(session)} />
  );

  // ONB-07: a person's first time on this phone. Only on Home, and never over an open shift or till of
  // theirs: one that comes down while it shows puts it away, and it comes back another time.
  const personId = signedInAs?.session.userId ?? null;
  const [firstTime, setFirstTime] = useState<string | null>(null);
  useEffect(() => {
    setFirstTime(null);
    if (!walkthrough || !personId) return;
    let live = true;
    void walkthrough
      .has(personId)
      .then((seen) => live && !seen && setFirstTime(personId))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [walkthrough, personId]);
  const mayBeShown = firstTime !== null && firstTime === personId;
  const [tillOpen, setTillOpen] = useState<boolean | null>(null);
  const tillStore = local?.till;
  useEffect(() => {
    setTillOpen(tillStore ? null : false);
    if (!mayBeShown || !tillStore) return;
    return tillStore.watch(({ tills }) =>
      setTillOpen(tills.some((till) => till.cashierId === personId)),
    );
  }, [mayBeShown, tillStore, personId]);
  const showWalkthrough =
    phase.kind === 'home' &&
    mayBeShown &&
    tillOpen === false &&
    (!local || sync !== null) &&
    !data.shifts.some((shift) => shift.status === 'open' && shift.attendantId === personId);
  const walkthroughDone = (userId: string) => {
    setFirstTime(null);
    void walkthrough?.add(userId).catch(() => undefined);
  };

  // NFR-25: the logo for the reports made here, fetched once while online and again when it changes.
  const logo = local?.logo;
  const lastSynced = data.lastSyncedAt;
  useEffect(() => {
    if (!logo || !syncToken || lastSynced === null) return;
    void logo.refresh(() => fetchLogo(syncToken)).catch(() => undefined);
  }, [logo, syncToken, lastSynced]);

  /** SHF-15: Share as PDF and Print for a report on the phone; neither needs a connection. */
  const reportOut = (
    from: Extract<Phase, { kind: 'report' | 'shift' }>,
    report: ReportState,
    card: CardReport,
  ) => {
    const station = {
      businessName: from.device.tenantName,
      stationName: data.stationName ?? from.device.stationName,
    };
    const till = local?.till;
    return {
      onShare:
        sharePdf &&
        (async () => {
          const address = (await logo?.address().catch(() => null)) ?? null;
          await sharePdf(
            reportHtml(report, card, { ...station, logo: address }),
            t('report.title'),
            reportFileName(report, station.stationName),
          );
        }),
      onPrint:
        till?.printing &&
        (async () => {
          const library = printer === undefined ? loadPrinter() : printer;
          const { printer: choice } = await till.printing!();
          if (!library || !choice)
            return setPhase({
              kind: 'printer',
              device: from.device,
              session: from.session,
              back: from,
            });
          await library.print(choice.address, printableReport(report, card, station, choice));
          showMessage(t('report.printed'));
        }),
    };
  };

  const wetStock = useWetStock(local?.wetStock);
  const stock = useStock(local?.stock);
  const expenses = useExpenses(local?.expenses);
  // NFR-22: photos go up once their record has, while someone is signed in with the server.
  const photos = usePhotos(local?.photos, api, syncToken, sync?.attention);

  // BR-SHF-05: renders again when a price changes, to ask for the meters at that moment.
  const stationId = 'device' in phase ? phase.device.stationId : '';
  usePriceClock(data.fuel, stationId, data.clockOffsetMs, now);
  const changesOf = (shift: ShiftState) =>
    priceChanges(
      shift,
      data.nozzles,
      data.fuel.flatMap(({ prices }) => prices),
      stationId,
      // A change at this very moment counts too.
      new Date(correctedTime(now(), data.clockOffsetMs) + 1),
    );
  const isDue = (shift: ShiftState) => changesOf(shift).some((change) => !change.reading);
  /** The shifts this person sees: their own, or the whole station's for who manages it. */
  const shiftsOf = (session: StaffSession) =>
    data.shifts.filter(
      (shift) => may(session, MANAGES_SHIFTS) || shift.attendantId === session.userId,
    );
  /** NOT-01: the device may still hold the last person's notifications until it has synced. */
  const inboxOf = (session: StaffSession) =>
    data.inbox.filter((item) => item.userId === session.userId);
  /** NOT-01: reads a notification and goes to what it is about. */
  const openItem = async (
    current: { device: RegisteredDevice; session: StaffSession },
    item: InboxItem,
    target: InboxTarget,
    /** NOT-01: a tapped alert opens the screen straight from wherever the person was, so Back goes home. */
    fromAlert = false,
  ) => {
    const { device, session } = current;
    if (!item.read) await save('notification_reads', { notification_id: item.id }, session);
    setPhase(
      target === 'variance'
        ? {
            kind: 'shift',
            device,
            session,
            shiftId: item.entityId,
            ...(fromAlert ? { from: 'home' as const } : {}),
          }
        : { kind: 'shifts', device, session },
    );
  };

  // A tapped push message opens once its person has signed in or unlocked. When it is not in their inbox, as
  // it has not synced yet or was for someone else who used this device, they get their own inbox instead.
  const mayOpenTapped = isOpen(phase) && !FORMS.includes(phase.kind);
  useEffect(() => {
    if (!tapped || !mayOpenTapped || !isOpen(phase)) return;
    setTapped(null);
    const { device, session } = phase;
    const item = inboxOf(session).find(({ id }) => id === tapped);
    const target = item && targetOf(item, may(session, MANAGES_SHIFTS));
    const inbox = () => setPhase({ kind: 'notifications', device, session });
    if (item && target) void openItem({ device, session }, item, target, true).catch(inbox);
    else inbox();
  });

  /** BR-SHF-05: this person's open shifts whose meters at a price change are still to be entered. */
  const readingsDue = (session: StaffSession) =>
    shiftsOf(session)
      .filter((shift) => mayClose(session, shift) && shift.status === 'open' && isDue(shift))
      .map((shift) => ({
        shift,
        changes: changesOf(shift).filter((change) => !change.reading),
      }));

  const readingsNotice = (
    current: { device: RegisteredDevice; session: StaffSession },
    from: 'home' | 'sell',
  ) => {
    const { device, session } = current;
    const due = readingsDue(session);
    if (due.length === 0) return null;
    return (
      <ReadingsDue
        due={due}
        secondary={from === 'sell'}
        onEnter={(shift) =>
          setPhase({ kind: 'price-readings', device, session, shiftId: shift.id, from })
        }
      />
    );
  };

  /** SHF-09, SHF-10, SHF-12: saves a closing, or a recount of one that was sent back. */
  const saveCount = async (
    current: { device: RegisteredDevice; session: StaffSession },
    shift: ShiftState,
    count: ShiftCount,
  ) => {
    const { device, session } = current;
    const { closingMeters, ...money } = count;
    const countId = await save(
      closingMeters ? 'shift_closings' : 'shift_declarations',
      (at) => ({
        shift_id: shift.id,
        ...(closingMeters ? { nozzles: JSON.stringify(closingMeters) } : {}),
        declared_cash_kobo: money.declaredCashKobo.toString(),
        cash_count: money.cashCount ? JSON.stringify(money.cashCount) : null,
        card_kobo: money.cardKobo?.toString() ?? null,
        transfer_kobo: money.transferKobo?.toString() ?? null,
        expected_cash_kobo: money.expectedCashKobo.toString(),
        petty_cash_kobo: money.pettyCashKobo.toString(),
        // For this device until the server's copy comes; the server works these out itself.
        expected_sales_kobo: money.expectedSalesKobo.toString(),
        variance_kobo: money.varianceKobo.toString(),
        band: money.band,
        declared_at: at.toISOString(),
        created_by: session.userId,
      }),
      session,
    );
    if (shift.attendantId !== session.userId || may(session, MANAGES_SHIFTS)) {
      setPhase({ kind: 'shifts', device, session });
      return;
    }
    // PLT-07: closing their own shift ends an attendant's session. Uploads stop with it, so a device
    // that is online sends the closing first; it is already saved either way.
    const ending: Phase = { kind: 'ending', device, session };
    setPhase(ending);
    // Known at once, so the check below holds before the next render too.
    phaseRef.current = ending;
    if (local && data.connected && !isOfflineSession(session)) {
      let timer: ReturnType<typeof setTimeout>;
      const limit = new Promise((resolve) => (timer = setTimeout(resolve, SEND_CLOSING_MS)));
      await Promise.race([local.syncNow().catch(() => undefined), limit]);
      clearTimeout(timer!);
    }
    // Removed or signed out by the server meanwhile.
    if (phaseRef.current.kind !== 'ending') return;
    // POS-12: the server works the cash out again; once its copy of the count is here, say its figure.
    const said = (local && (await countOn(local, shift.id, countId))) || money;
    signOut(
      device,
      session,
      t(said.band === 'automatic' ? 'close.signedOut' : 'close.signedOutWaiting', {
        variance: varianceText(said.varianceKobo),
      }),
      // Walk P1.4: red for a shortage only.
      money.varianceKobo < 0n ? 'alarm' : money.varianceKobo > 0n ? 'over' : 'ok',
    );
  };

  /** ADR 0038: until the trading day ends whoever may enter a total may replace it; then only an owner. */
  const mayReplaceTotal = (session: StaffSession, tradingDay: string) =>
    may(session, 'shift.variance.approve.tier2') ||
    !terminalTotalsSettled(
      tradingDay,
      data.tradingDayStart,
      new Date(correctedTime(now(), data.clockOffsetMs)),
    );

  /** SHF-13: a terminal's total, for one shift or, without one, the whole station's day. */
  const saveTerminal = (
    session: StaffSession,
    tradingDay: string,
    shiftId: string | null,
    label: string,
    totalKobo: bigint,
    photo?: TakenPhoto | null,
    reason?: string | null,
  ) =>
    save(
      'terminal_totals',
      (at) => ({
        shift_id: shiftId,
        trading_day: tradingDay,
        label,
        total_kobo: totalKobo.toString(),
        reason: reason ?? null,
        entered_at: at.toISOString(),
        entered_by_name: session.name,
      }),
      session,
    ).then(async (id) => {
      // NFR-22: the slip's photo waits on the device for the total to go up; it never fails the save.
      if (photo)
        await local?.photos?.add({
          docType: 'terminal_summary',
          entityId: id,
          taken: photo,
          createdBy: session.userId,
        });
      return id;
    });

  /** ADM-08: the newest announcement this person has not put away, as one line. */
  const announcementLine = (session: StaffSession) => {
    const at = new Date(correctedTime(now(), data.clockOffsetMs));
    const item = announcementFor(data.announcements, session.userId, at);
    return item ? (
      <AnnouncementLine
        key={item.id}
        item={item}
        onPutAway={() => void local?.putAway(item.id, session.userId)}
      />
    ) : null;
  };

  /** The shift left this device (closed elsewhere, or refused by the server) while its screen showed. */
  const shiftGone = (title: string, back: () => void, why: StringKey = 'sales.gone') => (
    <Screen onBack={back} title={title} subtitle={t(why)}></Screen>
  );

  /** The trading day now, by server-corrected time (BR-NUM-04). */
  const tradingToday = () =>
    tradingDayOf(new Date(correctedTime(now(), data.clockOffsetMs)), data.tradingDayStart);

  /** SHF-09: Close shift, from Shifts or Home: meters due at a price change are entered first. */
  const closeShift = (
    current: { device: RegisteredDevice; session: StaffSession },
    shift: ShiftState,
    from?: 'home' | 'shift',
    shiftFrom?: 'home',
  ) =>
    setPhase(
      shift.status === 'open' && isDue(shift)
        ? {
            device: current.device,
            session: current.session,
            kind: 'price-readings',
            shiftId: shift.id,
            from: 'close-shift',
          }
        : {
            device: current.device,
            session: current.session,
            kind: 'close-shift',
            shiftId: shift.id,
            ...(from ? { from } : {}),
            ...(shiftFrom ? { shiftFrom } : {}),
          },
    );

  /** Back from a screen opened from Home, the shift screen or Shifts. */
  const backFrom = (current: {
    device: RegisteredDevice;
    session: StaffSession;
    shiftId: string;
    from?: 'home' | 'shift';
    shiftFrom?: 'home';
  }): Phase => {
    const { device, session, shiftId, from, shiftFrom } = current;
    return from === 'shift'
      ? { kind: 'shift', device, session, shiftId, ...(shiftFrom ? { from: shiftFrom } : {}) }
      : { kind: from ?? 'shifts', device, session };
  };

  /** NFR-16: where a row under Home's Needs you leads. */
  const openNeed = (
    current: { device: RegisteredDevice; session: StaffSession },
    item: NeedItem,
  ) => {
    const { device, session } = current;
    switch (item.kind) {
      case 'recount':
        return setPhase({
          kind: 'close-shift',
          device,
          session,
          shiftId: item.shift.id,
          from: 'home',
        });
      case 'decide':
        return setPhase({
          kind: 'shift',
          device,
          session,
          shiftId: item.shift.id,
          from: 'home',
        });
      case 'refused':
        return setPhase({ kind: 'attention', device, session });
      case 'meter':
        return setPhase({ kind: 'notifications', device, session });
      case 'card':
        return setPhase(
          item.shiftId
            ? { kind: 'report', device, session, day: tradingToday(), shiftId: item.shiftId }
            : { kind: 'reports', device, session, from: 'home' },
        );
      case 'tillCard':
        return setPhase({ kind: 'reports', device, session, from: 'home' });
    }
  };

  const screen = (() => {
    switch (phase.kind) {
      case 'loading':
        return (
          <Screen title={t('brand.name')} subtitle={t('app.starting')}>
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
            noticeTone={phase.noticeTone}
            people={() => staff.people(phase.device.credential)}
            onSignedIn={(session) => signedIn(phase.device, session)}
            onJoin={() => setPhase({ kind: 'join', device: phase.device })}
          />
        );
      case 'join':
        return (
          <JoinScreen
            api={api}
            Scanner={Scanner}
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
        if (showWalkthrough)
          return (
            <WalkthroughScreen
              cards={walkthroughCards(
                phase.session.permissions ?? [],
                data.recordingMode,
                data.features,
              )}
              onDone={() => walkthroughDone(phase.session.userId)}
            />
          );
        return (
          <HomeScreen
            device={phase.device}
            session={phase.session}
            sync={local ? sync : null}
            onLock={lock}
            onSwitchUser={() => signOut(phase.device, phase.session)}
            onSyncNow={syncNow}
            onNeedsAttention={() => setPhase({ ...phase, kind: 'attention' })}
            onPumps={plan.fuel ? () => setPhase({ ...phase, kind: 'pumps' }) : undefined}
            onShift={(shift) =>
              setPhase({ ...phase, kind: 'shift', shiftId: shift.id, from: 'home' })
            }
            onSell={
              may(phase.session, 'fuel.sale.record')
                ? () => setPhase({ ...phase, kind: 'sell' })
                : undefined
            }
            onPumpTests={
              plan.fuel || data.shifts.some((shift) => shift.status === 'open')
                ? () => setPhase({ ...phase, kind: 'pump-tests' })
                : undefined
            }
            onSettings={() => setPhase({ ...phase, kind: 'settings' })}
            onDips={
              plan.fuel && local?.wetStock && may(phase.session, 'tank.dip.record')
                ? () => setPhase({ ...phase, kind: 'dips' })
                : undefined
            }
            dipsDue={openingDipsDue(wetStock, tradingToday())}
            onDeliveries={
              plan.fuel && local?.wetStock && may(phase.session, 'delivery.receive')
                ? () => setPhase({ ...phase, kind: 'deliveries' })
                : undefined
            }
            deliveryBusy={wetStock.draft !== null}
            onTransfers={
              plan.fuel && local?.wetStock && may(phase.session, 'delivery.receive')
                ? () => setPhase({ ...phase, kind: 'transfers' })
                : undefined
            }
            transfersWaiting={transfersToReceive(wetStock).length}
            onReceive={
              plan.shop && local?.stock && may(phase.session, 'goods.receive')
                ? () => setPhase({ ...phase, kind: 'receive' })
                : undefined
            }
            ordersToReceive={stock.orders.length}
            onCount={
              plan.shop && local?.stock && may(phase.session, 'stock.count')
                ? () => setPhase({ ...phase, kind: 'count' })
                : undefined
            }
            countsOpen={stock.counts.length}
            onOpenDrum={
              plan.shop &&
              local?.stock &&
              stock.drums.length > 0 &&
              may(phase.session, 'stock.count')
                ? () => setPhase({ ...phase, kind: 'open-drum' })
                : undefined
            }
            onWriteOff={
              plan.shop && local?.stock && may(phase.session, 'stock.writeoff.request')
                ? () => setPhase({ ...phase, kind: 'write-off' })
                : undefined
            }
            writeOffsWaiting={stock.writeOffs.length}
            onShopTransfer={
              plan.shop && local?.stock && may(phase.session, 'stock.transfer')
                ? () => setPhase({ ...phase, kind: 'shop-transfer' })
                : undefined
            }
            shopTransfersArriving={transfersArriving(stock).length}
            onExpenses={
              (plan.fuel || plan.shop) && local?.expenses && may(phase.session, 'expense.request')
                ? () => setPhase({ ...phase, kind: 'expenses' })
                : undefined
            }
            notice={readingsNotice(phase, 'home')}
            photos={
              <PhotoNotice summary={photos} onDismiss={(id) => void local?.photos?.drop(id)} />
            }
            photosWaiting={photos.waiting}
            noticeCount={readingsDue(phase.session).length}
            needs={
              local
                ? needsYou({
                    userId: phase.session.userId,
                    manages: may(phase.session, MANAGES_SHIFTS),
                    isOwner: may(phase.session, 'shift.variance.approve.tier2'),
                    shifts: data.shifts,
                    attention: visibleAttention(data.attention, {
                      userId: phase.session.userId,
                      seesAll: may(phase.session, 'sync.attention.view'),
                    }).length,
                    inbox: inboxOf(phase.session),
                    reports: data.reports,
                    terminals: data.terminals,
                    shopTills: data.shopTills,
                    today: tradingToday(),
                  })
                : []
            }
            onNeed={(item) => openNeed(phase, item)}
            manages={may(phase.session, MANAGES_SHIFTS)}
            today={
              local && may(phase.session, MANAGES_SHIFTS)
                ? todaySoFar({
                    day: tradingToday(),
                    dayStart: data.tradingDayStart,
                    shifts: data.shifts,
                    reports: data.reports,
                    nozzles: data.nozzles,
                  })
                : null
            }
            planNotice={
              plan.hadFuel && may(phase.session, 'shift.open') ? fuelNotice(phase.session) : null
            }
            onOpenShift={plan.fuel ? () => setPhase({ ...phase, kind: 'open-shift' }) : undefined}
            announcement={announcementLine(phase.session)}
            onSales={(shift) =>
              setPhase({ ...phase, kind: 'sales', shiftId: shift.id, from: 'home' })
            }
            onCloseShift={(shift) => closeShift(phase, shift, 'home')}
            now={now}
          />
        );
      case 'settings':
        return (
          <SettingsScreen
            device={phase.device}
            session={phase.session}
            stationName={sync?.stationName ?? undefined}
            onWalkthrough={() => setPhase({ ...phase, kind: 'walkthrough' })}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'walkthrough':
        return (
          <WalkthroughScreen
            cards={walkthroughCards(
              phase.session.permissions ?? [],
              data.recordingMode,
              data.features,
            )}
            onDone={() => {
              walkthroughDone(phase.session.userId);
              setPhase({ ...phase, kind: 'home' });
            }}
            onLeave={() => setPhase({ ...phase, kind: 'settings' })}
          />
        );
      case 'notifications': {
        const read = async (ids: readonly string[]) => {
          for (const id of ids)
            await save('notification_reads', { notification_id: id }, phase.session);
        };
        return (
          <NotificationsScreen
            items={inboxOf(phase.session)}
            mayDecide={may(phase.session, MANAGES_SHIFTS)}
            onRead={read}
            onOpen={(item, target) => openItem(phase, item, target)}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      }
      case 'attention':
        return (
          <NeedsAttentionScreen
            items={visibleAttention(sync?.attention ?? [], {
              userId: phase.session.userId,
              seesAll: may(phase.session, 'sync.attention.view'),
            })}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'pumps':
        return (
          <PumpsScreen
            pumps={sync?.pumps ?? []}
            mayChange={may(phase.session, 'pump.service.set')}
            onChange={(pump, outOfService, reason) =>
              save(
                'pump_service_events',
                { pump_id: pump.id, out_of_service: outOfService ? 1 : 0, reason },
                phase.session,
              )
            }
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'shifts': {
        const wholeStation = may(phase.session, MANAGES_SHIFTS);
        const today = tradingToday();
        return (
          <ShiftsScreen
            shifts={shiftsOf(phase.session)}
            closed={
              wholeStation
                ? data.reports.filter(
                    (report) => report.status !== 'pending_approval' && report.tradingDay === today,
                  )
                : []
            }
            nozzles={data.nozzles}
            today={{ tradingDay: today, dayStart: data.tradingDayStart }}
            wholeStation={wholeStation}
            stepOf={(shift) =>
              varianceStep(
                shift,
                phase.session.userId,
                may(phase.session, 'shift.variance.approve.tier2'),
              )
            }
            mayOpen={may(phase.session, 'shift.open') && !data.readOnly && plan.fuel}
            notice={
              data.readOnly ? (
                <ReadOnlyNotice owner={pays(phase.session)} />
              ) : plan.fuel ? undefined : (
                fuelNotice(phase.session)
              )
            }
            onOpen={() => setPhase({ ...phase, kind: 'open-shift' })}
            onShift={(shift) => setPhase({ ...phase, kind: 'shift', shiftId: shift.id })}
            onReport={(report) =>
              setPhase({
                ...phase,
                kind: 'report',
                day: report.tradingDay,
                shiftId: report.shiftId,
                from: 'shifts',
              })
            }
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      }
      case 'open-shift':
        // BR-SUB-03: also when the sync says so while the form is open.
        if (data.readOnly)
          return (
            <ReadOnlyScreen
              title={t('shifts.open')}
              owner={pays(phase.session)}
              onBack={() => setPhase({ ...phase, kind: 'shifts' })}
            />
          );
        if (!plan.fuel)
          return (
            <NotInPlanScreen
              title={t('shifts.open')}
              feature="forecourt.shifts"
              owner={pays(phase.session)}
              onBack={() => setPhase({ ...phase, kind: 'shifts' })}
            />
          );
        return (
          <OpenShiftScreen
            self={{ userId: phase.session.userId, name: phase.session.name }}
            attendants={data.attendants}
            forOthers={may(phase.session, MANAGES_SHIFTS)}
            nozzles={data.nozzles}
            shifts={data.shifts}
            onOpen={async (attendantId, nozzles, meterPhotos) => {
              const shiftId = await save(
                'shifts',
                (at) => ({
                  attendant_id: attendantId,
                  mode: data.recordingMode ?? 'per_transaction',
                  status: 'open',
                  opened_at: at.toISOString(),
                  nozzles: JSON.stringify(nozzles),
                }),
                phase.session,
              );
              // NFR-22, SHF-01: the meter photos wait on the device for the shift to go up.
              for (const { nozzleId, photo } of meterPhotos)
                await local?.photos?.add({
                  docType: 'meter_photo',
                  entityId: shiftId,
                  nozzleId,
                  taken: photo,
                  createdBy: phase.session.userId,
                });
              setPhase((current) =>
                current.kind === 'open-shift' ? { ...current, kind: 'shifts' } : current,
              );
            }}
            onBack={() => setPhase({ ...phase, kind: 'shifts' })}
          />
        );
      case 'till':
        return (
          <TillApp
            store={local?.till}
            readOnly={data.readOnly}
            notInPlan={!plan.shop}
            tillCashOutOf={(tillId) => tillCashOut(expenses.expenses, tillId).approvedKobo}
            save={(table, values) => save(table, values, phase.session)}
            device={phase.device}
            session={phase.session}
            clockOffsetMs={data.clockOffsetMs}
            now={now}
            onBack={() =>
              setPhase(
                phase.shiftId
                  ? { ...phase, kind: 'shift', shiftId: phase.shiftId }
                  : { ...phase, kind: 'home' },
              )
            }
            forecourtShiftId={phase.shiftId}
            Camera={BarcodeScanner}
            serverReceipt={
              isOfflineSession(phase.session) || !phase.session.token
                ? undefined
                : (no) => api.martReceipt(phase.session.token, phase.device.stationId, no)
            }
            checkManager={async (staffNumber, pin) => {
              const manager = await staff.check(phase.device.credential, staffNumber, pin);
              if (manager.mustChangePin) throw new Error(t('approve.mustChangePin'));
              if (!may(manager, 'mart.discount.override'))
                throw new Error(t('till.manager.notManager'));
              return manager.userId;
            }}
          />
        );
      case 'sell':
        return (
          <SellScreen
            shifts={sellingShifts(data.shifts, phase.session.userId)}
            nozzles={data.nozzles}
            fuel={data.fuel}
            stationId={phase.device.stationId}
            clockOffsetMs={data.clockOffsetMs}
            notice={readingsNotice(phase, 'sell')}
            onSell={(sale) =>
              save(
                'fuel_sales',
                (at) => ({
                  shift_id: sale.shiftId,
                  nozzle_id: sale.nozzle.id,
                  product_id: sale.nozzle.productId,
                  entered_as: sale.enteredAs,
                  quantity_milli: sale.quantityMilli.toString(),
                  unit_price_kobo: sale.unitPriceKobo.toString(),
                  amount_kobo: sale.amountKobo.toString(),
                  method: sale.method,
                  reference: sale.reference,
                  sold_at: at.toISOString(),
                }),
                phase.session,
              )
            }
            onBack={() => setPhase({ ...phase, kind: 'home' })}
            now={now}
          />
        );
      case 'sales': {
        const shift = data.shifts.find((each) => each.id === phase.shiftId);
        const back = () => setPhase(backFrom(phase));
        // SHF-15: a waiting shift's sales stay on the phone, for a manager or owner to read.
        const reading = shift?.status === 'pending_approval';
        if (!shift || (reading && !seesSales(phase.session))) {
          return shiftGone(t('sales.title'), back);
        }
        return (
          <SalesScreen
            readOnly={reading || !may(phase.session, 'fuel.sale.record')}
            shift={shift}
            nozzles={data.nozzles}
            isManager={may(phase.session, MANAGES_SHIFTS)}
            clockOffsetMs={data.clockOffsetMs}
            checkManager={async (staffNumber, pin) => {
              const manager = await staff.check(phase.device.credential, staffNumber, pin);
              if (manager.mustChangePin) throw new Error(t('approve.mustChangePin'));
              if (!may(manager, MANAGES_SHIFTS)) throw new Error(t('approve.notManager'));
              return manager.userId;
            }}
            onVoid={(sale, reason, note, approvedBy) =>
              save(
                'fuel_sale_voids',
                (at) => ({
                  sale_id: sale.id,
                  reason,
                  note,
                  approved_by: approvedBy,
                  voided_at: at.toISOString(),
                }),
                phase.session,
              )
            }
            onBack={back}
            now={now}
          />
        );
      }
      case 'close-shift': {
        const shift = data.shifts.find((each) => each.id === phase.shiftId);
        const back = () => setPhase(backFrom(phase));
        if (!shift) return shiftGone(t('close.title'), back);
        return (
          <ForecourtCloseShift
            till={local?.till}
            shift={shift}
            nozzles={data.nozzles}
            fuel={data.fuel}
            stationId={phase.device.stationId}
            limits={data.varianceLimits}
            clockOffsetMs={data.clockOffsetMs}
            expenses={shiftCashOut(expenses.expenses, shift.id)}
            onSubmit={(count) => saveCount(phase, shift, count)}
            onReadings={() => setPhase({ ...phase, kind: 'price-readings', from: 'close-shift' })}
            onBack={back}
            now={now}
          />
        );
      }
      case 'shift': {
        const { device, session, shiftId } = phase;
        const shift = data.shifts.find((each) => each.id === shiftId);
        const back = () => setPhase({ kind: phase.from ?? 'shifts', device, session });
        if (!shift) return shiftGone(t('shifts.title'), back);
        const wholeStation = may(session, MANAGES_SHIFTS);
        const report = wholeStation
          ? data.reports.find((each) => each.shiftId === shiftId)
          : undefined;
        const card = report && shiftCard(report, data.terminals, data.shopTills);
        const here = { device, session, shiftId, from: 'shift' as const };
        const via = phase.from ? { shiftFrom: phase.from } : {};
        return (
          <ShiftScreen
            key={shiftId}
            shift={shift}
            nozzles={data.nozzles}
            today={{ tradingDay: tradingToday(), dayStart: data.tradingDayStart }}
            step={varianceStep(shift, session.userId, may(session, 'shift.variance.approve.tier2'))}
            report={report}
            card={card}
            onEnter={
              report &&
              ((...typed) => saveTerminal(session, report.tradingDay, report.shiftId, ...typed))
            }
            mayReplace={report && mayReplaceTotal(session, report.tradingDay)}
            {...(report && card ? reportOut(phase, report, card) : {})}
            mayClose={mayClose(session, shift)}
            repriced={shift.status === 'open' && changesOf(shift).length > 0}
            onSales={() => setPhase({ ...here, ...via, kind: 'sales' })}
            onSeeSales={
              shift.status !== 'open' && seesSales(session)
                ? () => setPhase({ ...here, ...via, kind: 'sales' })
                : undefined
            }
            onReadings={() =>
              setPhase({ device, session, shiftId, kind: 'price-readings', from: 'shift' })
            }
            onClose={() => closeShift(phase, shift, 'shift', phase.from)}
            onDecide={async (declarationId, decision, comment) => {
              await save(
                'shift_decisions',
                { shift_id: shift.id, declaration_id: declarationId, decision, comment },
                session,
              );
              if (decision === 'approve') back();
            }}
            onRecount={() => setPhase({ ...here, ...via, kind: 'close-shift' })}
            onShop={
              shift.status === 'open' &&
              shift.attendantId === session.userId &&
              may(session, 'fuel.sale.record') &&
              (plan.shop || data.openTills.some((till) => till.shiftId === shiftId))
                ? () => setPhase({ device, session, shiftId, kind: 'till' })
                : undefined
            }
            onBack={back}
          />
        );
      }
      case 'price-readings': {
        const { device, session, shiftId, from } = phase;
        const shift = data.shifts.find((each) => each.id === shiftId);
        const back = () =>
          setPhase(
            from === 'shift'
              ? { kind: 'shift', device, session, shiftId }
              : { kind: from === 'close-shift' ? 'shifts' : from, device, session },
          );
        if (shift?.status !== 'open') return shiftGone(t('readings.title'), back);
        return (
          <PriceReadingsScreen
            shift={shift}
            changes={changesOf(shift)}
            readAt={() => new Date(correctedTime(now(), data.clockOffsetMs))}
            onSave={async (readings) => {
              for (const { change, meter } of readings) {
                await save(
                  'shift_price_readings',
                  (at) => ({
                    shift_id: shiftId,
                    nozzle_id: change.nozzle.id,
                    effective_at: change.effectiveAt.toISOString(),
                    meter,
                    read_at: at.toISOString(),
                  }),
                  session,
                );
              }
              setPhase((current) => {
                if (current.kind !== 'price-readings') return current;
                return from === 'close-shift' || from === 'shift'
                  ? { kind: from, device, session: current.session, shiftId }
                  : { kind: from, device, session: current.session };
              });
            }}
            onBack={back}
          />
        );
      }
      case 'dips':
        return (
          <DipsScreen
            snapshot={wetStock}
            tradingDayStart={data.tradingDayStart}
            clockOffsetMs={data.clockOffsetMs}
            now={now}
            onSave={async (dip) => {
              const dipId = await save(
                'dips',
                (at) => ({
                  tank_id: dip.tankId,
                  purpose: dip.purpose,
                  dip_mm: dip.dipMm,
                  water_mm: dip.waterMm,
                  // BR-WET-01: shown until the server's row, with its own figure, comes down.
                  volume_milli: dip.volumeMilli.toString(),
                  dipped_at: at.toISOString(),
                  trading_day: tradingDayOf(at, data.tradingDayStart),
                }),
                phase.session,
              );
              // WET-01, NFR-22: the dip photo waits on the device for the dip to go up.
              if (dip.photo)
                await local?.photos?.add({
                  docType: 'dip_photo',
                  entityId: dipId,
                  taken: dip.photo,
                  createdBy: phase.session.userId,
                });
            }}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'expenses':
        return (
          <ExpenseScreen
            snapshot={expenses}
            shifts={data.shifts.filter((shift) => shift.status === 'open')}
            userId={phase.session.userId}
            manages={may(phase.session, MANAGES_SHIFTS)}
            tradingDayStart={data.tradingDayStart}
            clockOffsetMs={data.clockOffsetMs}
            now={now}
            onSave={async (expense) => {
              const expenseId = await save(
                'expenses',
                (at) => ({
                  category_id: expense.categoryId,
                  amount_kobo: expense.amountKobo.toString(),
                  payee: expense.payee,
                  source: expense.source,
                  shift_id: expense.shiftId,
                  till_session_id: expense.tillSessionId,
                  spent_on: expense.spentOn,
                  note: expense.note,
                  // EXP1-02: shown until the server's row comes down; the server takes its own.
                  made_at: at.toISOString(),
                  trading_day: tradingDayOf(at, data.tradingDayStart),
                  limit_kobo: expense.limitKobo.toString(),
                }),
                phase.session,
              );
              // EXP1-06: the receipt waits on the device for the expense to go up.
              if (expense.photo)
                await local?.photos?.add({
                  docType: 'expense_receipt',
                  entityId: expenseId,
                  taken: expense.photo,
                  createdBy: phase.session.userId,
                });
            }}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'deliveries': {
        const store = local?.wetStock;
        const saveRow = (table: string, values: (at: Date) => Record<string, unknown>) =>
          save(table, values, phase.session);
        return (
          <DeliveryScreen
            snapshot={wetStock}
            onStart={async (draft, tanks) => {
              if (!store) throw new Error(t('wet.noLocal'));
              await startDelivery({
                save: saveRow,
                store,
                tradingDayStart: data.tradingDayStart,
                startedAt: new Date(correctedTime(now(), data.clockOffsetMs)),
                draft,
                tanks,
              });
            }}
            onConfirm={async (delivery, after) => {
              if (!store) throw new Error(t('wet.noLocal'));
              await confirmDelivery({
                save: saveRow,
                store,
                tradingDayStart: data.tradingDayStart,
                delivery,
                after,
              });
            }}
            onCancel={async () => {
              await store?.saveDraft(null);
            }}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      }
      case 'transfers': {
        const saveRow = (table: string, values: (at: Date) => Record<string, unknown>) =>
          save(table, values, phase.session);
        return (
          <TransferScreen
            snapshot={wetStock}
            loadTargets={
              isOfflineSession(phase.session)
                ? undefined
                : async () =>
                    (await api.transferTargets(phase.session.token, phase.device.stationId)).targets
            }
            onSend={async (transfer) => {
              if (!local?.wetStock) throw new Error(t('wet.noLocal'));
              await sendTransfer({
                save: saveRow,
                tradingDayStart: data.tradingDayStart,
                transfer,
              });
            }}
            onArrive={async (arrival) => {
              if (!local?.wetStock) throw new Error(t('wet.noLocal'));
              await recordArrival({
                save: saveRow,
                tradingDayStart: data.tradingDayStart,
                arrival,
              });
            }}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      }
      case 'receive':
        return (
          <ReceiveScreen
            snapshot={stock}
            onSave={async (receipt, orderLines) => {
              if (!local?.stock) throw new Error(t('stock.noLocal'));
              await saveReceipt({
                save: (table, values) => save(table, values, phase.session),
                receipt,
                orderLines,
              });
              return receiptWaits(receipt, orderLines);
            }}
            serverReceipts={
              isOfflineSession(phase.session) || !phase.session.token || !api.martRecentReceipts
                ? undefined
                : () => api.martRecentReceipts!(phase.session.token, phase.device.stationId)
            }
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'count':
        return (
          <CountScreen
            snapshot={stock}
            userId={phase.session.userId}
            Camera={BarcodeScanner}
            onSave={async (entry) => {
              if (!local?.stock) throw new Error(t('stock.noLocal'));
              await saveCountEntry({
                save: (table, values) => save(table, values, phase.session),
                entry,
                userId: phase.session.userId,
              });
            }}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'write-off':
        return (
          <WriteOffScreen
            snapshot={stock}
            onSave={async (writeOff) => {
              if (!local?.stock) throw new Error(t('stock.noLocal'));
              const writeOffId = await save(
                'stock_write_offs',
                writeOffRow(writeOff, phase.session.userId),
                phase.session,
              );
              // INV-07: the goods' photo waits on the device for the write-off to go up.
              if (writeOff.photo)
                await local?.photos?.add({
                  docType: 'write_off_photo',
                  entityId: writeOffId,
                  taken: writeOff.photo,
                  createdBy: phase.session.userId,
                });
            }}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'open-drum':
        return (
          <OpenDrumScreen
            snapshot={stock}
            onSave={async (opening) => {
              if (!local?.stock) throw new Error(t('stock.noLocal'));
              await save('stock_drum_openings', drumOpeningRow(opening), phase.session);
            }}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'shop-transfer':
        return (
          <StockTransferScreen
            snapshot={stock}
            onSend={async (transfer) => {
              if (!local?.stock) throw new Error(t('stock.noLocal'));
              await save(
                'stock_transfers',
                stockTransferRow(transfer, phase.session.userId),
                phase.session,
              );
            }}
            onArrive={async (arrival) => {
              if (!local?.stock) throw new Error(t('stock.noLocal'));
              await save('stock_transfer_arrivals', stockArrivalRow(arrival), phase.session);
            }}
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'pump-tests':
        return (
          <PumpTestsScreen
            shifts={data.shifts.filter(({ status }) => status === 'open')}
            nozzles={data.nozzles}
            onTest={(test) =>
              save(
                'pump_tests',
                (at) => ({
                  shift_id: test.shiftId,
                  nozzle_id: test.nozzleId,
                  dispensed_milli: test.dispensedMilli.toString(),
                  returned_milli: test.returnedMilli.toString(),
                  // The server sets `witness` to their name once it has checked them (SHF-08).
                  witness_staff_number: test.witnessStaffNumber,
                  reverses_id: null,
                  reason: null,
                  tested_at: at.toISOString(),
                }),
                phase.session,
              )
            }
            onTakeBack={(test, reason) =>
              save(
                'pump_tests',
                (at) => ({ reverses_id: test.id, reason, tested_at: at.toISOString() }),
                phase.session,
              )
            }
            onBack={() => setPhase({ ...phase, kind: 'home' })}
          />
        );
      case 'reports': {
        const at = correctedTime(now(), data.clockOffsetMs);
        const dayOf = (time: number) => tradingDayOf(new Date(time), data.tradingDayStart);
        const today = dayOf(at);
        const yesterday = dayOf(at - 24 * 60 * 60 * 1000);
        const day = phase.day ?? today;
        const { session, device } = phase;
        const shifts = new Map(data.shifts.map((shift) => [shift.id, shift]));
        return (
          <ShiftReportsScreen
            stationName={data.stationName ?? device.stationName}
            today={today}
            yesterday={yesterday}
            day={day}
            onDay={(next) => setPhase({ ...phase, day: next })}
            reports={data.reports}
            terminals={data.terminals}
            shopTills={data.shopTills}
            openShifts={
              data.shifts.filter(
                (shift) => shift.status === 'open' && dayOf(shift.openedAt.getTime()) === day,
              ).length
            }
            chipOf={(report) => {
              const shift = shifts.get(report.shiftId);
              return shift && report.status === 'pending_approval'
                ? shiftChip(
                    shift,
                    varianceStep(
                      shift,
                      session.userId,
                      may(session, 'shift.variance.approve.tier2'),
                    ),
                  )
                : undefined;
            }}
            onEnter={(...typed) => saveTerminal(session, day, null, ...typed)}
            mayReplace={mayReplaceTotal(session, day)}
            onReport={({ shiftId }) => setPhase({ ...phase, kind: 'report', day, shiftId })}
            loadDay={async (wanted) => {
              const kept = pastDays.current.get(wanted);
              if (kept) return kept;
              // DEV-07: signed in offline there is no server session yet.
              if (!session.token) throw new NetworkError();
              const read = pastDay(
                wanted,
                await api.shiftDay(session.token, device.stationId, wanted),
              );
              const cache = pastDays.current;
              cache.set(wanted, read);
              // The last few days only.
              for (const old of [...cache.keys()].slice(0, Math.max(0, cache.size - 5)))
                cache.delete(old);
              return read;
            }}
            onPastReport={(past, { shiftId }) =>
              setPhase({ ...phase, kind: 'report', day: past.tradingDay, shiftId, past })
            }
            onBack={() =>
              setPhase({
                kind: phase.from === 'home' ? 'home' : 'shifts',
                device: phase.device,
                session: phase.session,
              })
            }
          />
        );
      }
      case 'report': {
        const { past } = phase;
        const report = (past?.reports ?? data.reports).find(
          (each) => each.shiftId === phase.shiftId,
        );
        const back = () =>
          setPhase(
            phase.from === 'shifts'
              ? { kind: 'shifts', device: phase.device, session: phase.session }
              : {
                  kind: 'reports',
                  device: phase.device,
                  session: phase.session,
                  day: phase.day,
                  ...(phase.from === 'home' ? { from: 'home' as const } : {}),
                },
          );
        if (!report) return shiftGone(t('report.title'), back, 'report.gone');
        const card = past
          ? past.cards[report.shiftId]!
          : shiftCard(report, data.terminals, data.shopTills);
        return (
          <ShiftReportScreen
            report={report}
            card={card}
            onEnter={
              past
                ? undefined
                : (...typed) =>
                    saveTerminal(phase.session, report.tradingDay, report.shiftId, ...typed)
            }
            mayReplace={mayReplaceTotal(phase.session, report.tradingDay)}
            {...reportOut(phase, report, card)}
            onSales={
              seesSales(phase.session)
                ? () =>
                    setPhase({
                      kind: 'report-sales',
                      device: phase.device,
                      session: phase.session,
                      shiftId: report.shiftId,
                      back: phase,
                    })
                : undefined
            }
            onBack={back}
          />
        );
      }
      case 'printer':
        return (
          <PrinterScreen
            store={local!.till!}
            printer={printer === undefined ? loadPrinter() : printer}
            cashierName={phase.session.name}
            now={() => new Date(correctedTime(now(), data.clockOffsetMs))}
            fetchLogo={() => fetchLogo(phase.session.token)}
            onBack={() => setPhase({ ...phase.back, session: phase.session })}
          />
        );
      case 'report-sales': {
        const { session, shiftId } = phase;
        const back = () => setPhase(phase.back);
        const waiting = data.shifts.find((each) => each.id === shiftId);
        if (waiting?.status === 'pending_approval') {
          return (
            <SalesScreen
              readOnly
              shift={waiting}
              nozzles={data.nozzles}
              isManager={may(session, MANAGES_SHIFTS)}
              clockOffsetMs={data.clockOffsetMs}
              checkManager={() => Promise.reject(new Error(t('common.notSaved')))}
              onVoid={() => Promise.reject(new Error(t('common.notSaved')))}
              onBack={back}
              now={now}
            />
          );
        }
        return (
          <ShiftSalesScreen
            key={shiftId}
            load={async (offset) => {
              // DEV-07: signed in offline there is no token: it needs the internet.
              if (!session.token) throw new NetworkError();
              return api.shiftSales(session.token, shiftId, offset);
            }}
            onBack={back}
          />
        );
      }
      case 'ending':
        return (
          <Screen title={t('close.ending')} subtitle={t('close.sending')}>
            {null}
          </Screen>
        );
      case 'locked':
        return (
          <LockScreen
            api={api}
            device={phase.device}
            session={phase.session}
            onUnlocked={(fresh) => {
              if (!isOfflineSession(phase.session))
                ending.current = api.signOut(phase.session.token).catch(() => undefined);
              signedIn(phase.device, fresh);
            }}
            onSwitchUser={() => signOut(phase.device, phase.session)}
          />
        );
    }
  })();

  // NFR-16: the bottom bar, under the screens a person moves between; hidden on inner screens, PIN screens
  // and while the keyboard is open.
  const barAt: BarKey | null =
    phase.kind === 'home'
      ? 'home'
      : phase.kind === 'shifts'
        ? 'shifts'
        : phase.kind === 'notifications'
          ? 'alerts'
          : phase.kind === 'reports' && phase.from === 'home'
            ? 'reports'
            : null;
  let bar: ReactNode = null;
  if (barAt && isOpen(phase) && !keyboardOpen && !showWalkthrough) {
    const { device, session } = phase;
    const manages = may(session, MANAGES_SHIFTS);
    const items = barItems({
      synced: Boolean(local),
      sells:
        may(session, 'fuel.sale.record') && sellingShifts(data.shifts, session.userId).length > 0,
      // BIL-08, ROLE-05: a till that is open can always be finished, and decided on.
      tills:
        (plan.shop && may(session, 'mart.sale.record')) ||
        data.openTills.some(
          (till) => !till.shiftId && (manages || till.cashierId === session.userId),
        ),
      onTill: () => setPhase({ kind: 'till', device, session }),
      mayShifts:
        ownShifts(session).length > 0 ||
        (may(session, 'shift.open') && (plan.fuel || plan.hadFuel)),
      mayReports: manages,
      deciding: manages
        ? data.shifts.filter(
            (shift) =>
              shift.status === 'pending_approval' &&
              varianceStep(shift, session.userId, may(session, 'shift.variance.approve.tier2')) ===
                'decide',
          ).length
        : 0,
      unread: inboxOf(session).filter((item) => !item.read).length,
      go: (key) =>
        setPhase(
          key === 'home'
            ? { kind: 'home', device, session }
            : key === 'sell'
              ? { kind: 'sell', device, session }
              : key === 'shifts'
                ? { kind: 'shifts', device, session }
                : key === 'reports'
                  ? { kind: 'reports', device, session, from: 'home' }
                  : { kind: 'notifications', device, session },
        ),
    });
    if (items.length > 1)
      bar = (
        <BottomBar
          items={items}
          current={barAt}
          onHome={() => setPhase({ kind: 'home', device, session })}
        />
      );
  }

  return (
    <View
      style={{ flex: 1 }}
      // Every touch anywhere restarts the idle timer, without taking the touch from the screen.
      onStartShouldSetResponderCapture={() => {
        touched();
        return false;
      }}
    >
      <BarBelowProvider value={bar !== null}>
        <View style={{ flex: 1 }}>{screen}</View>
      </BarBelowProvider>
      {bar}
      <StatusBarCover />
      <MessageHost />
    </View>
  );
}
