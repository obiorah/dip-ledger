import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import {
  correctedTime,
  formatNaira,
  formatQuantity,
  parseNaira,
  parseQuantity,
  promotionRunning,
  quantityWithUnit,
  type ReceiptData,
  type TillPaymentMethod,
  tradingDayOf,
  unitNameFor,
  vatRateAt,
} from '@dip-ledger/domain';
import type { StaffSession } from '../api';
import { t } from '../i18n';
import { ReadOnlyScreen } from '../FromDipLedger';
import { NotInPlanScreen } from '../plan';
import { newId } from '../sync/ids';
import type { SaveValues } from '../sync/local-sync';
import { formatLagosTime } from '../screens/NeedsAttentionScreen';
import {
  Button,
  Card,
  Choices,
  colors,
  ErrorText,
  Field,
  Line,
  Notice,
  Screen,
  showMessage,
  styles as ui,
} from '../ui';
import { forecourtCatalogue, shelfPriceKobo, type TillItem } from './catalogue';
import {
  addFuelFreeItem,
  addItem,
  addPayment,
  applyPromotions,
  approveDiscounts,
  cartChangeKobo,
  cartSettled,
  cartTotals,
  discountsNeedManager,
  dueKobo,
  EMPTY_CART,
  fuelSalesFor,
  removeLine,
  removePayment,
  saleColumns,
  setLineDiscount,
  setQuantity,
  setSaleDiscount,
  stepOf,
  type Cart,
  type FreeItemOf,
} from './cart';
import { AmountField } from './fields';
import { fetchLogo as fetchTenantLogo } from './logo';
import { loadPrinter, printReceipt, type ReceiptPrinter } from './printer';
import { cartReceipt, receiptEmail } from './receipt-data';
import { TillPrinter } from './TillPrinter';
import { BurstDetector, scannedCode } from './scanner';
import {
  tillPhase,
  type QuickKey,
  type ServerReceipt,
  type TillSnapshot,
  type TillState,
  type TillStore,
} from './till-store';
import { CloseTill, DecideTills, TILL_TIER1, TillWaiting, tillsWaiting } from './TillClose';
import {
  DiscountScreen,
  ManagerPin,
  ReturnScreen,
  TillSales,
  type CheckManager,
} from './TillReturns';

// POS-01 to POS-06, POS-09 to POS-11, POS-14: the mart till on the station app. Everything is saved on the device
// and uploads later (offline first); the server works every total out again.

/** POS-02: the camera's barcode reader, as StationApp gives it (expo-camera), or a test's. */
export type BarcodeCamera = ComponentType<{
  onScanned: (code: string) => void;
  onCancel: () => void;
  /** POS-09: the QR code of a receipt, not the barcode of a product. */
  receipt?: boolean;
}>;

export interface TillAppProps {
  store: TillStore | undefined;
  /** DEV-03: saves one record on the device (LocalSync.save as this person). */
  save: (table: string, values: SaveValues) => Promise<string>;
  device: RegisteredDevice;
  session: StaffSession;
  clockOffsetMs: number | null;
  now: () => number;
  onBack: () => void;
  /** POS-02: loaded only when the cashier taps Scan. */
  Camera?: BarcodeCamera;
  /** POS-06, POS-09: a manager's staff number and PIN, checked on this phone as SHF-06's. */
  checkManager?: CheckManager;
  /** POS-07: the Bluetooth printer, loaded only when used; null when this app build lacks it. */
  printer?: ReceiptPrinter | null;
  /** POS-07: the business's logo as base64, fetched once when a printer is chosen. */
  fetchLogo?: (token: string) => Promise<string | null>;
  /** POS-09: an older receipt read from the server; left out when signed in offline. */
  serverReceipt?: ServerReceipt;
  /** EXP1-03: the approved expenses paid from a mart till's cash, as this device knows them. */
  tillCashOutOf?: (tillId: string) => bigint;
  /**
   * POS-12: sells the forecourt items in this shift of the attendant's, on a till of its own that opens
   * with no float and closes with the shift. Left out for the mart till.
   */
  forecourtShiftId?: string;
  /** BR-SUB-03: no till may be opened; one that is open sells on and closes. */
  readOnly?: boolean;
  /** BIL-08: the plan has no till; one that is open sells on and closes. */
  notInPlan?: boolean;
}

/** POS-02: quick keys to a page: three across, four down. */
export const KEYS_PER_PAGE = 12;

const may = (session: StaffSession, permission: string) =>
  session.permissions?.includes(permission) ?? false;

const naira = (kobo: bigint) => formatNaira(kobo);

/**
 * POS-06, POS-09: who approves discounts, voids and returns at the till. The phone knows a person's
 * permissions but not their scope, so it goes by the one only managers have; the server checks scope.
 */
export const MANAGES_TILL = 'mart.discount.override';

const noManager: CheckManager = () => Promise.reject(new Error(t('till.manager.notManager')));

export function TillApp(props: TillAppProps) {
  const { store, session, device } = props;
  const [snapshot, setSnapshot] = useState<TillSnapshot | null>(null);
  const [deciding, setDeciding] = useState(false);
  useEffect(() => store?.watch(setSnapshot), [store]);
  const forecourt = props.forecourtShiftId ?? null;
  const owner = may(session, 'subscription.manage');

  if (!store)
    return <Screen title={t('till.title')} subtitle={t('till.noLocal')} onBack={props.onBack} />;
  if (!snapshot) return <Screen title={t('till.title')} onBack={props.onBack} />;
  if (!snapshot.stationId)
    return <Screen title={t('till.title')} subtitle={t('till.notSynced')} onBack={props.onBack} />;

  if (forecourt) {
    // POS-12: once the shift is closed, here or by a manager elsewhere, its till stays closed: opening
    // another would only be refused by the server, again and again.
    if (!snapshot.openShiftIds.includes(forecourt))
      return (
        <Screen
          scroll
          title={t('till.forecourt.title')}
          subtitle={t('till.forecourt.closed')}
          onBack={props.onBack}
        />
      );
    // POS-12: the shift's till, open until the shift's cash is counted.
    const till = snapshot.tills.find(
      (each) =>
        each.shiftId === forecourt &&
        each.deviceId === device.deviceId &&
        tillPhase(each) === 'open',
    );
    // TODO(PRD-GAP): BR-SUB-03, POS-12: may an open shift still open its shop-items till while read-only? Not now: the
    // server refuses it as a new till. One that was open sells on.
    if (!till && props.readOnly)
      return (
        <ReadOnlyScreen title={t('till.forecourt.title')} owner={owner} onBack={props.onBack} />
      );
    if (!till && props.notInPlan)
      return (
        <NotInPlanScreen
          title={t('till.forecourt.title')}
          feature="mart.pos"
          owner={owner}
          onBack={props.onBack}
        />
      );
    if (!till) return <OpenForecourt {...props} shiftId={forecourt} />;
    return <Sell {...props} store={store} snapshot={snapshot} till={till} decideButton={null} />;
  }

  // POS-11: a manager decides the station's tills that wait.
  if (deciding)
    return (
      <DecideTills
        tills={snapshot.tills}
        session={session}
        save={props.save}
        device={device}
        onBack={() => setDeciding(false)}
      />
    );
  const waiting = may(session, TILL_TIER1) ? tillsWaiting(snapshot.tills).length : 0;
  const decideButton =
    waiting > 0 ? (
      <Button
        title={t('till.decide.button', { count: waiting })}
        variant="text"
        onPress={() => setDeciding(true)}
      />
    ) : null;

  // POS-01: one till per cashier per device at a time; POS-11: it stays theirs until it closes.
  const till = snapshot.tills.find(
    (each) =>
      each.cashierId === session.userId &&
      each.deviceId === device.deviceId &&
      each.shiftId === null &&
      tillPhase(each) !== 'closed',
  );
  if (!till && props.readOnly)
    return (
      <ReadOnlyScreen title={t('till.open.title')} owner={owner} onBack={props.onBack}>
        {decideButton}
      </ReadOnlyScreen>
    );
  if (!till && props.notInPlan)
    return (
      <NotInPlanScreen
        title={t('till.open.title')}
        feature="mart.pos"
        owner={owner}
        onBack={props.onBack}
      >
        {decideButton}
      </NotInPlanScreen>
    );
  // ROLE-05: somebody who sells no more. Their open till can still be closed, below.
  const sells = may(session, 'mart.sale.record');
  if (!till && !sells)
    return (
      <Screen
        scroll
        title={t('till.title')}
        subtitle={t(decideButton ? 'till.noTill' : 'till.noRight')}
        onBack={props.onBack}
      >
        {decideButton}
      </Screen>
    );
  if (!till) return <OpenTill {...props} snapshot={snapshot} decideButton={decideButton} />;
  const phase = tillPhase(till);
  if (phase === 'waiting')
    return <TillWaiting till={till} onBack={props.onBack} decideButton={decideButton} />;
  if (phase === 'recount' || !sells)
    return (
      <CloseTill
        till={till}
        limits={snapshot.settings.varianceLimits}
        terminalNames={snapshot.terminalNames}
        parkedCount={snapshot.parked.filter((each) => each.tillId === till.id).length}
        save={props.save}
        device={device}
        session={session}
        onBack={props.onBack}
      />
    );
  return (
    <Sell {...props} store={store} snapshot={snapshot} till={till} decideButton={decideButton} />
  );
}

/** POS-12: the forecourt till opens by itself, with no float, for the shift. */
function OpenForecourt({
  save,
  device,
  session,
  onBack,
  shiftId,
}: TillAppProps & { shiftId: string }) {
  const [failed, setFailed] = useState(false);
  const started = useRef(false);
  const open = () => {
    setFailed(false);
    save('till_sessions', (at) => ({
      cashier_id: session.userId,
      opening_float_kobo: '0',
      shift_id: shiftId,
      station_id: device.stationId,
      cashier_name: session.name,
      status: 'open',
      opened_at: at.toISOString(),
      device_id: device.deviceId,
    })).catch(() => setFailed(true));
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    open();
  });
  return (
    <Screen scroll title={t('till.forecourt.title')} subtitle={session.name} onBack={onBack}>
      {failed ? (
        <>
          <ErrorText>{t('common.notSaved')}</ErrorText>
          <Button title={t('till.forecourt.retry')} onPress={open} />
        </>
      ) : null}
    </Screen>
  );
}

/** POS-01: the till opens with the cash in the drawer, ₦0 or the business's default. */
function OpenTill({
  snapshot,
  save,
  device,
  session,
  onBack,
  decideButton,
}: TillAppProps & { snapshot: TillSnapshot; decideButton: ReactNode }) {
  const [text, setText] = useState(naira(snapshot.settings.openingFloatKobo));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    const float = parseNaira(text);
    if (float === null || float < 0n) return setError(t('till.open.badFloat'));
    setBusy(true);
    try {
      await save('till_sessions', (at) => ({
        cashier_id: session.userId,
        opening_float_kobo: float.toString(),
        station_id: device.stationId,
        cashier_name: session.name,
        status: 'open',
        opened_at: at.toISOString(),
        device_id: device.deviceId,
      }));
      showMessage(t('till.open.opened', { amount: naira(float) }));
    } catch {
      setError(t('common.notSaved'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen
      scroll
      title={t('till.open.title')}
      subtitle={t('till.open.subtitle')}
      onBack={onBack}
      backDisabled={busy}
      footer={<Button title={t('till.open.button')} busy={busy} onPress={() => void open()} />}
    >
      <Field
        label={t('till.open.float')}
        keyboardType="decimal-pad"
        large
        value={text}
        onChangeText={(next) => {
          setText(next);
          setError(null);
        }}
      />
      <ErrorText>{error}</ErrorText>
      {decideButton}
    </Screen>
  );
}

type View_ =
  | { kind: 'sell' }
  | { kind: 'pay' }
  | { kind: 'parked' }
  | { kind: 'camera' }
  | { kind: 'unknown'; code: string }
  | { kind: 'discount'; lineId: string | null }
  | { kind: 'approve' }
  | { kind: 'sales' }
  | { kind: 'return' }
  | { kind: 'close' }
  | { kind: 'printer' }
  | { kind: 'fuelFree' };

function Sell({
  store,
  snapshot,
  till,
  save,
  device,
  session,
  clockOffsetMs,
  now,
  onBack,
  Camera,
  checkManager = noManager,
  printer = loadPrinter(),
  fetchLogo = fetchTenantLogo,
  serverReceipt,
  tillCashOutOf,
  decideButton,
}: TillAppProps & {
  store: TillStore;
  snapshot: TillSnapshot;
  till: TillState;
  decideButton: ReactNode;
}) {
  const [cart, setCart] = useState<Cart>(EMPTY_CART);
  const [view, setView] = useState<View_>({ kind: 'sell' });
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const at = () => new Date(correctedTime(now(), clockOffsetMs));
  const vatRateBp = vatRateAt(snapshot.vatRates, at());
  const stationId = snapshot.stationId!;
  // POS-12: at the forecourt only the items marked so are rung up; a free item may be any.
  const forecourt = till.shiftId !== null;
  const everything = snapshot.catalogue;
  const catalogue = useMemo(
    () => (forecourt ? forecourtCatalogue(everything) : everything),
    [forecourt, everything],
  );
  /** POS-06: the promotions running now, and a free item at its shelf price (nothing when it has none). */
  const running = snapshot.promotions.filter((each) => promotionRunning(each, at()));
  const freeItemOf: FreeItemOf = (productId) => {
    const item = everything.item(productId, null);
    if (!item) return null;
    return { item, priceKobo: shelfPriceKobo(snapshot.prices, item, stationId, at()) ?? 0n };
  };
  // POS-06 buy-X-get-Y: the free items follow what is bought, after every change to the sale.
  const promoted = applyPromotions(cart, running, freeItemOf, newId);
  useEffect(() => {
    if (promoted !== cart) setCart(promoted);
  }, [promoted, cart]);
  const fuelPromotions = running.filter((each) => each.kind === 'fuel_free_item');

  /** POS-02: the shelf price shown beside each way to sell an item in the search results. */
  const priceOf = (item: TillItem) => shelfPriceKobo(snapshot.prices, item, stationId, at());
  /** POS-02, POS-03: one of an item at its shelf price. */
  const ring = (item: TillItem) => {
    const price = priceOf(item);
    if (price === null) return showMessage(t('till.noPrice', { name: item.name }));
    setCart((current) => addItem(current, item, price, newId));
    setSearch('');
  };
  /** POS-02, POS-04: a scanned code; an unknown one asks which item it is. */
  const scanned = (code: string) => {
    const item = catalogue.byBarcode(code);
    if (item) return ring(item);
    if (may(session, 'product.catalogue.manage')) return setView({ kind: 'unknown', code });
    // TODO(PRD-GAP): POS-04 says "if the cashier has permission"; we take product.catalogue.manage.
    showMessage(t('till.unknown.callManager', { code }));
  };

  const parkedHere = snapshot.parked.filter((each) => each.tillId === till.id);
  const totals = cartTotals(cart, vatRateBp);
  const isManager = may(session, MANAGES_TILL);
  /** POS-06: payment waits for a manager's PIN when a discount is above the cashier's limit. */
  const charge = () =>
    setView(
      !isManager && discountsNeedManager(cart, snapshot.settings.discountLimitBp)
        ? { kind: 'approve' }
        : { kind: 'pay' },
    );

  if (view.kind === 'discount') {
    const line = view.lineId ? cart.lines.find((each) => each.id === view.lineId) : undefined;
    const index = line ? cart.lines.indexOf(line) : -1;
    const amount = line
      ? (totals.lines[index]?.grossKobo ?? 0n)
      : totals.lines.reduce((sum, each) => sum + each.grossKobo - each.lineDiscountKobo, 0n);
    return (
      <DiscountScreen
        title={line ? t('till.discount.line', { name: line.item.name }) : t('till.discount.sale')}
        amountKobo={amount}
        currentKobo={line ? (line.discountKobo ?? 0n) : (cart.saleDiscountKobo ?? 0n)}
        onApply={(discount) => {
          const next = line
            ? setLineDiscount(cart, line.id, discount)
            : setSaleDiscount(cart, discount);
          if (next) setCart(next);
          setView({ kind: 'sell' });
        }}
        onBack={() => setView({ kind: 'sell' })}
      />
    );
  }
  if (view.kind === 'approve')
    return (
      <Screen
        scroll
        title={t('till.discount.title')}
        subtitle={t('till.discount.needsManager')}
        onBack={() => setView({ kind: 'sell' })}
      >
        <Line
          label={t('till.discount.title')}
          value={`−₦${naira(totals.discountKobo)}`}
          hint={`${t('till.total')} ₦${naira(totals.totalKobo)}`}
        />
        <ManagerPin
          checkManager={checkManager}
          confirmTitle={t('till.manager.approve')}
          onApproved={(managerId) => {
            setCart(approveDiscounts(cart, managerId));
            showMessage(t('till.discount.approved'));
            setView({ kind: 'pay' });
          }}
        />
      </Screen>
    );
  /** POS-07: prints in the background; a failed print never blocks or undoes a sale. */
  const print = (data: ReceiptData) => {
    const choice = snapshot.printer;
    if (!printer || !choice) return false;
    printReceipt(printer, choice, data).catch(() => showMessage(t('till.print.failed')));
    return true;
  };
  /** POS-13: the receipt goes by email once the sale is on the server (the worker sends it). */
  const email = (saleId: string, address: string) =>
    save('receipt_emails', { sale_id: saleId, email: address });

  if (view.kind === 'printer')
    return (
      <TillPrinter
        printer={printer}
        choice={snapshot.printer}
        header={snapshot.header}
        cashierName={session.name}
        now={at}
        fetchLogo={() => fetchLogo(session.token)}
        onChoose={(choice) => store.choosePrinter(choice)}
        onBack={() => setView({ kind: 'sell' })}
      />
    );
  if (view.kind === 'sales')
    return (
      <TillSales
        tillId={till.id}
        sales={snapshot.sales}
        isManager={isManager}
        checkManager={checkManager}
        onVoid={async (sale, reason, note, approvedBy) => {
          await save('mart_sale_voids', (when) => ({
            till_session_id: till.id,
            sale_id: sale.id,
            reason,
            note,
            approved_by: approvedBy,
            station_id: device.stationId,
            created_by: session.userId,
            voided_at: when.toISOString(),
          }));
          showMessage(t('till.void.done', { receipt: sale.receiptNo }));
        }}
        // POS-12: goods come back at the mart till, not the forecourt.
        onReturn={forecourt ? undefined : () => setView({ kind: 'return' })}
        onBack={() => setView({ kind: 'sell' })}
        // TODO(PRD-GAP): POS-07 does not say how far back a reprint goes. The phone reprints the sales of
        // the open till (what it holds); an older receipt can still be emailed from the web later (P1.5 PR 6).
        onReprint={async (sale) => {
          if (!printer || !snapshot.printer) return showMessage(t('till.print.choose'));
          const data = await store.savedReceipt(sale.id, snapshot);
          if (!data) return showMessage(t('till.print.notHere'));
          print(data);
          showMessage(t('till.print.reprinted', { receipt: sale.receiptNo }));
        }}
        onEmail={async (sale, address) => {
          await email(sale.id, address);
          showMessage(t('till.email.queued', { receipt: sale.receiptNo }));
        }}
      />
    );
  if (view.kind === 'return')
    return (
      <ReturnScreen
        store={store}
        Camera={Camera}
        server={serverReceipt}
        promotions={snapshot.promotions}
        returnLimitKobo={snapshot.settings.returnLimitKobo}
        isManager={isManager}
        checkManager={checkManager}
        onSave={async (back) => {
          await save('mart_returns', (when) => ({
            till_session_id: till.id,
            sale_id: back.saleId,
            reason: back.reason,
            note: back.note,
            refund_method: back.refundMethod,
            refund_kobo: back.refundKobo.toString(),
            approved_by: back.approvedBy,
            lines: JSON.stringify(back.lines),
            station_id: device.stationId,
            vat_kobo: back.vatKobo.toString(),
            created_by: session.userId,
            returned_at: when.toISOString(),
          }));
          setView({ kind: 'sales' });
        }}
        onBack={() => setView({ kind: 'sales' })}
      />
    );

  if (view.kind === 'close')
    return (
      <CloseTill
        till={till}
        limits={snapshot.settings.varianceLimits}
        terminalNames={snapshot.terminalNames}
        parkedCount={parkedHere.length}
        save={save}
        device={device}
        session={session}
        onBack={() => setView({ kind: 'sell' })}
        pettyCashKobo={tillCashOutOf?.(till.id)}
      />
    );

  if (view.kind === 'camera' && Camera)
    return (
      <Camera
        onScanned={(code) => {
          setView({ kind: 'sell' });
          scanned(code);
        }}
        onCancel={() => setView({ kind: 'sell' })}
      />
    );
  if (view.kind === 'unknown')
    return (
      <UnknownBarcode
        code={view.code}
        snapshot={snapshot}
        priceOf={priceOf}
        onPick={async (item, link) => {
          setView({ kind: 'sell' });
          ring(item);
          if (!link) return;
          try {
            await save('barcode_links', { product_id: item.productId, code: view.code });
            showMessage(t('till.unknown.linked', { code: view.code, name: item.name }));
          } catch {
            showMessage(t('common.notSaved'));
          }
        }}
        onBack={() => setView({ kind: 'sell' })}
      />
    );
  if (view.kind === 'fuelFree') {
    // TODO(PRD-GAP): POS-06 free item with fuel: today's fuel sales at this station on this phone, of
    // shifts kept sale by sale; the server checks the sale again and that it earns only one.
    const today = tradingDayOf(at(), snapshot.dayStart);
    const offers = snapshot.fuelSales.filter(
      (each) => tradingDayOf(new Date(each.soldAt), snapshot.dayStart) === today,
    );
    return (
      <Screen
        scroll
        title={t('till.free.title')}
        subtitle={t('till.free.subtitle')}
        onBack={() => setView({ kind: 'sell' })}
      >
        {fuelPromotions.map((promotion) => {
          const earning = fuelSalesFor(cart, promotion, offers);
          return (
            <Card key={promotion.id}>
              <Text style={ui.label}>
                {t('till.free.promotion', {
                  name: promotion.name,
                  amount: naira(promotion.minFuelKobo ?? 0n),
                })}
              </Text>
              {earning.length === 0 ? <Text style={ui.note}>{t('till.free.none')}</Text> : null}
              {earning.map((offer) => (
                <Button
                  key={offer.id}
                  title={t('till.free.sale', {
                    amount: naira(offer.amountKobo),
                    at: formatLagosTime(new Date(offer.soldAt)),
                  })}
                  variant="secondary"
                  slim
                  onPress={() => {
                    const next = addFuelFreeItem(cart, promotion, offer, freeItemOf, newId);
                    if (!next) return showMessage(t('till.free.notSold'));
                    setCart(next);
                    const added = next.lines[next.lines.length - 1]!;
                    showMessage(t('till.free.added', { name: added.item.name }));
                    setView({ kind: 'sell' });
                  }}
                />
              ))}
            </Card>
          );
        })}
      </Screen>
    );
  }
  if (view.kind === 'parked')
    return (
      <Screen
        scroll
        title={t('till.parked', { count: parkedHere.length })}
        onBack={() => setView({ kind: 'sell' })}
      >
        {parkedHere.map((each) => {
          const sum = cartTotals(each.cart, vatRateBp);
          return (
            <Card key={each.id}>
              <Text style={ui.body}>
                {t('till.parkedOne', {
                  count: each.cart.lines.length,
                  amount: naira(sum.totalKobo),
                  at: formatLagosTime(new Date(each.parkedAt)),
                })}
              </Text>
              <Button
                title={t('till.resume')}
                variant="secondary"
                slim
                onPress={() => {
                  if (cart.lines.length > 0) return showMessage(t('till.resumeFirst'));
                  setCart(each.cart);
                  void store.unpark(each.id);
                  setView({ kind: 'sell' });
                }}
              />
            </Card>
          );
        })}
      </Screen>
    );
  if (view.kind === 'pay')
    return (
      <Pay
        cart={cart}
        vatRateBp={vatRateBp}
        onChange={setCart}
        onBack={() => setView({ kind: 'sell' })}
        onFinish={async (address) => {
          // POS-08: the number is taken first, so two sales never share one.
          const code = snapshot.stationCode;
          const number = code ? await store.takeReceiptNumber(code) : null;
          if (!number) return showMessage(t('till.noCode'));
          const sold = cartTotals(cart, vatRateBp);
          const columns = saleColumns(cart);
          const change = cartChangeKobo(cart);
          let soldAt = at();
          const saleId = await save('mart_sales', (when) => ({
            till_session_id: till.id,
            receipt_no: number.receiptNo,
            receipt_seq: number.seq,
            sale_discount_kobo: (cart.saleDiscountKobo ?? 0n).toString(),
            total_kobo: sold.totalKobo.toString(),
            approved_by: cart.approvedBy ?? null,
            lines: JSON.stringify(columns.lines),
            payments: JSON.stringify(columns.payments),
            // Shown until the server's copy comes; it works these out itself.
            station_id: device.stationId,
            gross_kobo: sold.grossKobo.toString(),
            discount_kobo: sold.discountKobo.toString(),
            vat_kobo: sold.vatKobo.toString(),
            sold_at: (soldAt = when).toISOString(),
            created_by: session.userId,
            device_id: device.deviceId,
          }));
          print(
            cartReceipt(cart, sold, {
              receiptNo: number.receiptNo,
              soldAt,
              cashierName: session.name,
              header: snapshot.header,
            }),
          );
          // The sale is saved: an email that fails to save is only a lost email, said so.
          let emailed = false;
          if (address)
            emailed = await email(saleId, address).then(
              () => true,
              () => false,
            );
          const done =
            change > 0n
              ? t('till.sold', { receipt: number.receiptNo, change: naira(change) })
              : t('till.soldNoChange', { receipt: number.receiptNo });
          showMessage(
            !address
              ? done
              : `${done} ${emailed ? t('till.email.queued', { receipt: number.receiptNo }) : t('common.notSaved')}`,
          );
          setCart(EMPTY_CART);
          setView({ kind: 'sell' });
        }}
      />
    );

  const results = search.trim() ? catalogue.search(search, 20) : [];
  const keys = pageOf(snapshot.quickKeys, page);
  const pages = pageCount(snapshot.quickKeys);

  return (
    <Screen
      scroll
      title={t(forecourt ? 'till.forecourt.title' : 'till.title')}
      subtitle={session.name}
      onBack={onBack}
      footer={
        <View style={local.footer}>
          <Line
            label={t('till.total')}
            value={`₦${naira(totals.totalKobo)}`}
            sum
            hint={
              (totals.discountKobo > 0n
                ? `${t('till.discount.shown', { amount: naira(totals.discountKobo) })} · `
                : '') + `${t('till.vat')} ₦${naira(totals.vatKobo)}`
            }
          />
          <View style={local.row}>
            <View style={local.grow}>
              <Button
                title={t('till.park')}
                variant="secondary"
                tall
                disabled={cart.lines.length === 0}
                onPress={async () => {
                  const done = await store.park({
                    tillId: till.id,
                    cashierId: session.userId,
                    cart,
                    at: at(),
                  });
                  if (done === 'full') return showMessage(t('till.parkedFull'));
                  setCart(EMPTY_CART);
                  showMessage(t('till.parkedDone'));
                }}
              />
            </View>
            <View style={local.wide}>
              <Button
                title={t('till.charge', { amount: naira(totals.totalKobo) })}
                disabled={cart.lines.length === 0}
                onPress={charge}
              />
            </View>
          </View>
        </View>
      }
    >
      <ScannerCatch onCode={scanned} />
      <View style={local.row}>
        <View style={local.grow}>
          <ScanAwareField
            label={t('till.search')}
            labelShown={false}
            placeholder={t('till.search')}
            value={search}
            onChangeText={setSearch}
            onScan={scanned}
          />
        </View>
        {Camera ? (
          <Button
            title={t('till.scan')}
            variant="secondary"
            slim
            onPress={() => setView({ kind: 'camera' })}
          />
        ) : null}
      </View>
      {search.trim() && results.length === 0 ? (
        <Text style={ui.note}>{t('till.noResults', { text: search.trim() })}</Text>
      ) : null}
      {results.map((item) => (
        <ItemRow
          key={item.productId}
          item={item}
          snapshot={snapshot}
          priceOf={priceOf}
          onPick={ring}
        />
      ))}

      {!search.trim() && keys.length > 0 ? (
        <View>
          <Text style={ui.label}>{t('till.quickKeys')}</Text>
          <View style={local.grid}>
            {keys.map((key) => {
              const item = catalogue.item(key.productId, key.unitId);
              if (!item) return null;
              return (
                <Pressable
                  key={`${key.page}-${key.position}`}
                  accessibilityRole="button"
                  accessibilityLabel={item.unitId ? `${item.name}, ${item.unitName}` : item.name}
                  style={local.key}
                  onPress={() => ring(item)}
                >
                  <Text style={local.keyText} numberOfLines={2}>
                    {item.name}
                  </Text>
                  {item.unitId ? <Text style={ui.note}>{item.unitName}</Text> : null}
                </Pressable>
              );
            })}
          </View>
          {pages > 1 ? (
            <Button
              title={`${t('till.nextPage')} · ${t('till.page', { at: page + 1, count: pages })}`}
              variant="text"
              onPress={() => setPage((page + 1) % pages)}
            />
          ) : null}
        </View>
      ) : null}

      {fuelPromotions.length > 0 ? (
        <Button
          title={t('till.free.button')}
          variant="text"
          onPress={() => setView({ kind: 'fuelFree' })}
        />
      ) : null}
      {parkedHere.length > 0 ? (
        <Button
          title={t('till.parked', { count: parkedHere.length })}
          variant="text"
          onPress={() => setView({ kind: 'parked' })}
        />
      ) : null}
      <Button
        title={t(forecourt ? 'till.forecourt.sales' : 'till.sales.button')}
        variant="text"
        onPress={() => setView({ kind: 'sales' })}
      />
      {cart.lines.length === 0 ? (
        <Button
          title={t('till.print.button')}
          variant="text"
          onPress={() => setView({ kind: 'printer' })}
        />
      ) : null}
      {cart.lines.length === 0 && !forecourt ? (
        <Button
          title={t('till.close.button')}
          variant="text"
          onPress={() => setView({ kind: 'close' })}
        />
      ) : null}
      {decideButton}

      {forecourt && catalogue.items.length === 0 ? (
        <Text style={ui.note}>{t('till.forecourt.none')}</Text>
      ) : null}
      {cart.lines.length === 0 ? <Text style={ui.note}>{t('till.empty')}</Text> : null}
      {cart.lines.map((line, index) =>
        line.promotionId ? (
          <FreeRow
            key={line.id}
            name={line.item.name}
            unit={line.item.unitName}
            quantityMilli={line.quantityMilli}
            promotion={snapshot.promotions.find((each) => each.id === line.promotionId)?.name ?? ''}
            // A buy-X-get-Y item follows what is bought; one with fuel the cashier may take off.
            onRemove={line.fuelSaleId ? () => setCart(removeLine(cart, line.id)) : undefined}
          />
        ) : (
          <CartRow
            key={line.id}
            name={line.item.name}
            unit={line.item.unitName}
            step={stepOf(line.item)}
            quantityMilli={line.quantityMilli}
            priceKobo={line.unitPriceKobo}
            amountKobo={totals.lines[index]?.netKobo ?? 0n}
            discountKobo={line.discountKobo ?? 0n}
            onDiscount={() => setView({ kind: 'discount', lineId: line.id })}
            open={selected === line.id}
            onToggle={() => setSelected(selected === line.id ? null : line.id)}
            onQuantity={(quantity) => {
              const next = setQuantity(cart, line.id, quantity);
              if (next === cart && quantity > 0n)
                return showMessage(
                  t('till.badQuantity', {
                    name: line.item.name,
                    step: formatQuantity(stepOf(line.item)),
                    unit: unitNameFor(stepOf(line.item), line.item.unitName),
                  }),
                );
              setCart(next);
            }}
            onRemove={() => setCart(removeLine(cart, line.id))}
          />
        ),
      )}
      {cart.lines.length > 0 ? (
        <Button
          title={
            cart.saleDiscountKobo
              ? `${t('till.discount.saleButton')} · −₦${naira(cart.saleDiscountKobo)}`
              : t('till.discount.saleButton')
          }
          variant="text"
          onPress={() => setView({ kind: 'discount', lineId: null })}
        />
      ) : null}
    </Screen>
  );
}

/** POS-02: the quick keys of one page, by position. */
export function pageOf(keys: readonly QuickKey[], index: number): QuickKey[] {
  const pages = [...new Set(keys.map((key) => key.page))].sort((a, b) => a - b);
  const page = pages[index];
  return keys
    .filter((key) => key.page === page)
    .sort((a, b) => a.position - b.position)
    .slice(0, KEYS_PER_PAGE);
}

export function pageCount(keys: readonly QuickKey[]): number {
  return new Set(keys.map((key) => key.page)).size;
}

/**
 * POS-02: catches a hardware scanner with no field of the cashier's focused. A hidden field holds the
 * focus without opening the keyboard; Enter ends a code.
 */
function ScannerCatch({ onCode }: { onCode: (code: string) => void }) {
  const [text, setText] = useState('');
  return (
    <TextInput
      testID="till-scanner"
      autoFocus
      showSoftInputOnFocus={false}
      caretHidden
      importantForAutofill="no"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={local.hidden}
      value={text}
      // onChange, not onChangeText: this field is no one's to type in, and is not a touch target.
      onChange={(event) => setText(event.nativeEvent.text)}
      blurOnSubmit={false}
      onSubmitEditing={() => {
        const code = scannedCode(text);
        setText('');
        if (code) onCode(code);
      }}
    />
  );
}

/**
 * POS-02: the search field. Text that came in a scanner's burst is a code: Enter rings it up and clears
 * the field, rather than leaving it to search with.
 */
function ScanAwareField({
  onScan,
  onChangeText,
  value,
  ...field
}: {
  onScan: (code: string) => void;
  onChangeText: (text: string) => void;
  value: string;
} & Omit<Parameters<typeof Field>[0], 'onChangeText' | 'value'>) {
  const burst = useMemo(() => new BurstDetector(), []);
  const [scanned, setScanned] = useState(false);
  return (
    <Field
      {...field}
      value={value}
      autoCorrect={false}
      blurOnSubmit={false}
      onChangeText={(next) => {
        if (burst.isBurst(value, next)) setScanned(true);
        else if (!next) setScanned(false);
        onChangeText(next);
      }}
      onSubmitEditing={() => {
        if (!scanned) return;
        setScanned(false);
        const code = scannedCode(value);
        onChangeText('');
        if (code) onScan(code);
      }}
    />
  );
}

function ItemRow({
  item,
  snapshot,
  priceOf,
  onPick,
}: {
  item: TillItem;
  snapshot: TillSnapshot;
  /** POS-02: the shelf price of one way to sell the item, or null when it has none. */
  priceOf: (way: TillItem) => bigint | null;
  onPick: (item: TillItem) => void;
}) {
  const ways = snapshot.catalogue.unitsOf(item.productId);
  return (
    <Card>
      <Text style={ui.body}>{item.name}</Text>
      <View style={local.wrap}>
        {ways.map((way) => (
          <Button
            key={way.unitId ?? 'base'}
            title={unitPriceTitle(way.unitName, priceOf(way))}
            variant="secondary"
            slim
            onPress={() => onPick(way)}
          />
        ))}
      </View>
    </Card>
  );
}

/** POS-02: "piece · ₦200.50", or "piece · No price" when the station has no price for it. */
function unitPriceTitle(unitName: string, priceKobo: bigint | null): string {
  return `${unitName} · ${priceKobo === null ? t('till.noPriceShort') : `₦${naira(priceKobo)}`}`;
}

/** POS-06: a promotion's free item: nothing to pay, no quantity to change. */
function FreeRow({
  name,
  unit,
  quantityMilli,
  promotion,
  onRemove,
}: {
  name: string;
  unit: string;
  quantityMilli: bigint;
  promotion: string;
  onRemove?: () => void;
}) {
  return (
    <Card>
      <Line
        label={name}
        value={t('till.free.value')}
        hint={t('till.free.hint', {
          quantity: formatQuantity(quantityMilli),
          unit: unitNameFor(quantityMilli, unit),
          name: promotion,
        })}
      />
      {onRemove ? (
        <Button
          title={t('till.remove')}
          label={`${t('till.remove')}, ${name}`}
          variant="destructive"
          slim
          onPress={onRemove}
        />
      ) : null}
    </Card>
  );
}

function CartRow({
  name,
  unit,
  step,
  quantityMilli,
  priceKobo,
  amountKobo,
  discountKobo,
  onDiscount,
  open,
  onToggle,
  onQuantity,
  onRemove,
}: {
  name: string;
  unit: string;
  step: bigint;
  quantityMilli: bigint;
  priceKobo: bigint;
  amountKobo: bigint;
  discountKobo: bigint;
  onDiscount: () => void;
  open: boolean;
  onToggle: () => void;
  onQuantity: (quantityMilli: bigint) => void;
  onRemove: () => void;
}) {
  const [typed, setTyped] = useState(formatQuantity(quantityMilli));
  useEffect(() => setTyped(formatQuantity(quantityMilli)), [quantityMilli]);
  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${quantityWithUnit(quantityMilli, unit)}`}
        style={local.lineTap}
        onPress={onToggle}
      >
        <Line
          label={name}
          value={`₦${naira(amountKobo)}`}
          hint={
            t('till.each', {
              quantity: formatQuantity(quantityMilli),
              unit: unitNameFor(quantityMilli, unit),
              price: naira(priceKobo),
            }) +
            (discountKobo > 0n
              ? ` · ${t('till.discount.shown', { amount: naira(discountKobo) })}`
              : '')
          }
          hintFigures
        />
      </Pressable>
      <View style={local.row}>
        <Button
          title="−"
          label={t('till.less')}
          variant="secondary"
          slim
          onPress={() => onQuantity(quantityMilli - step)}
        />
        <Button
          title="+"
          label={t('till.more')}
          variant="secondary"
          slim
          onPress={() => onQuantity(quantityMilli + step)}
        />
        {open ? (
          <>
            <Button
              title={t('till.discount.button')}
              label={`${t('till.discount.button')}, ${name}`}
              variant="secondary"
              slim
              onPress={onDiscount}
            />
            <Button title={t('till.remove')} variant="destructive" slim onPress={onRemove} />
          </>
        ) : null}
      </View>
      {open ? (
        <Field
          label={t('till.quantity', { unit })}
          keyboardType="decimal-pad"
          value={typed}
          onChangeText={setTyped}
          onEndEditing={() => {
            const quantity = parseQuantity(typed);
            if (quantity !== null && quantity !== quantityMilli) onQuantity(quantity);
          }}
        />
      ) : null}
    </Card>
  );
}

/** POS-05: cash with change, card and transfer, in any mix; done when they add up to the total. */
function Pay({
  cart,
  vatRateBp,
  onChange,
  onBack,
  onFinish,
}: {
  cart: Cart;
  vatRateBp: number;
  onChange: (cart: Cart) => void;
  onBack: () => void;
  /** POS-13: with the address typed for this receipt, or null. */
  onFinish: (email: string | null) => Promise<void>;
}) {
  const due = dueKobo(cart, vatRateBp);
  const [email, setEmail] = useState('');
  const [method, setMethod] = useState<TillPaymentMethod>('cash');
  const [amount, setAmount] = useState(naira(due > 0n ? due : 0n));
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setAmount(naira(due > 0n ? due : 0n)), [due]);
  const settled = cartSettled(cart, vatRateBp);
  const total = cartTotals(cart, vatRateBp).totalKobo;

  const add = () => {
    const given = parseNaira(amount);
    if (given === null) return setError(t('till.pay.badAmount'));
    const next = addPayment(cart, vatRateBp, {
      id: newId(),
      method,
      givenKobo: given,
      reference: reference.trim() || null,
    });
    if ('error' in next) return setError(t(`till.pay.${next.error}`));
    setError(null);
    setReference('');
    onChange(next);
  };

  return (
    <Screen
      scroll
      title={t('till.pay.title')}
      onBack={onBack}
      backDisabled={busy}
      footer={
        settled ? (
          <Button
            title={t('till.pay.finish')}
            busy={busy}
            onPress={async () => {
              const address = receiptEmail(email);
              if (address === false) return setError(t('till.email.bad'));
              setBusy(true);
              try {
                await onFinish(address);
              } catch {
                setError(t('common.notSaved'));
              } finally {
                setBusy(false);
              }
            }}
          />
        ) : (
          <Button title={t('till.pay.add')} onPress={add} />
        )
      }
    >
      <Line label={t('till.total')} value={`₦${naira(total)}`} />
      {cart.payments.map((payment) => (
        <View key={payment.id} style={local.row}>
          <View style={local.grow}>
            <Line
              label={t(`method.${payment.method}`)}
              value={`₦${naira(payment.amountKobo)}`}
              hint={payment.reference ?? undefined}
            />
          </View>
          <Button
            title={t('till.remove')}
            variant="text"
            slim
            onPress={() => onChange(removePayment(cart, payment.id))}
          />
        </View>
      ))}
      <Line label={t('till.pay.due')} value={`₦${naira(due > 0n ? due : 0n)}`} sum />
      {cartChangeKobo(cart) > 0n ? (
        <Notice tone="ok">
          <Text style={local.change}>
            {t('till.pay.change')} ₦{naira(cartChangeKobo(cart))}
          </Text>
        </Notice>
      ) : null}
      {!settled ? (
        <>
          <Choices
            label={t('till.pay.method')}
            across={3}
            value={method}
            onChange={setMethod}
            options={(['cash', 'card', 'transfer'] as const).map((value) => ({
              value,
              title: t(`method.${value}`),
            }))}
          />
          <AmountField
            label={method === 'cash' ? t('till.pay.given') : t('till.pay.amount')}
            value={amount}
            onChangeText={(next) => {
              setAmount(next);
              setError(null);
            }}
          />
          {method !== 'cash' ? (
            <Field label={t('till.pay.reference')} value={reference} onChangeText={setReference} />
          ) : null}
        </>
      ) : (
        <Field
          label={t('till.email.label')}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={254}
          value={email}
          onChangeText={(next) => {
            setEmail(next);
            setError(null);
          }}
        />
      )}
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}

/** POS-04: picks the item an unknown code belongs to, and may link the code to it. */
function UnknownBarcode({
  code,
  snapshot,
  priceOf,
  onPick,
  onBack,
}: {
  code: string;
  snapshot: TillSnapshot;
  priceOf: (way: TillItem) => bigint | null;
  onPick: (item: TillItem, link: boolean) => void;
  onBack: () => void;
}) {
  const [search, setSearch] = useState('');
  const [link, setLink] = useState(true);
  const results = search.trim() ? snapshot.catalogue.search(search, 20) : [];
  return (
    <Screen
      scroll
      title={t('till.unknown.title')}
      subtitle={t('till.unknown.subtitle', { code })}
      onBack={onBack}
    >
      <Field label={t('till.search')} value={search} onChangeText={setSearch} autoFocus />
      <Choices
        label={t('till.unknown.link', { code })}
        heading
        value={link ? ['link'] : []}
        onChange={() => setLink(!link)}
        options={[{ value: 'link', title: t('till.unknown.link', { code }) }]}
        across={1}
      />
      {results.map((item) => (
        <ItemRow
          key={item.productId}
          item={item}
          snapshot={snapshot}
          priceOf={priceOf}
          onPick={(way) => onPick(way, link)}
        />
      ))}
    </Screen>
  );
}

const local = StyleSheet.create({
  footer: { gap: 8 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  grow: { flex: 1 },
  wide: { flex: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  key: {
    width: '31%',
    minHeight: 64,
    padding: 8,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: colors.ink,
    backgroundColor: colors.white,
    justifyContent: 'center',
  },
  keyText: { fontSize: 15, color: colors.ink, fontWeight: '600' },
  change: { fontSize: 22, color: colors.ink, fontWeight: '700' },
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  lineTap: { minHeight: 48, justifyContent: 'center' },
});
