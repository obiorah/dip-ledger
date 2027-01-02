import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { TILL_RETURN_REASONS, TILL_VOID_REASONS } from '@dip-ledger/contracts';
import {
  buyXGetYFreeMilli,
  formatNaira,
  formatQuantity,
  isValidPin,
  refundNeedsManager,
  returnRefund,
  type TillPaymentMethod,
  unitNameFor,
} from '@dip-ledger/domain';
import type { StationPromotion } from './cart';
import { ApiError, messageFor } from '../api';
import { t } from '../i18n';
import { PinEntry } from '../pin-pad';
import { newId } from '../sync/ids';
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
  PrivateField,
  Screen,
  showMessage,
  styles as ui,
} from '../ui';
import { AmountField } from './fields';
import { parseDiscount } from './cart';
import { receiptEmail } from './receipt-data';
import { scannedReceiptNo } from './receipt-qr';
import type { BarcodeCamera } from './TillApp';
import type {
  ReceiptForReturn,
  ReceiptLine,
  ServerReceipt,
  TillSaleState,
  TillStore,
} from './till-store';

// POS-06, POS-09: the manager's PIN at the till, discounts, voids and returns. Each is saved on the
// device and checked again on the server, the PIN included.

/** POS-06, POS-09, SHF-06: a manager of this station signed in on this phone, by staff number and PIN. */
export type CheckManager = (staffNumber: string, pin: string) => Promise<string>;

const naira = (kobo: bigint) => formatNaira(kobo);

const failed = (failure: unknown) =>
  failure instanceof ApiError
    ? messageFor(failure)
    : failure instanceof Error
      ? failure.message
      : t('common.notSaved');

/** A manager types their staff number and PIN on the cashier's phone. */
export function ManagerPin({
  checkManager,
  confirmTitle,
  disabled = false,
  onApproved,
}: {
  checkManager: CheckManager;
  confirmTitle: string;
  disabled?: boolean;
  onApproved: (managerId: string) => Promise<void> | void;
}) {
  const [staffNumber, setStaffNumber] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      await onApproved(await checkManager(staffNumber.trim(), pin));
    } catch (failure) {
      setError(failed(failure));
    } finally {
      setPin('');
      setBusy(false);
    }
  };
  return (
    <View>
      <Text style={ui.note}>{t('till.manager.why')}</Text>
      <PrivateField
        label={t('sales.managerNumber')}
        keyboardType="number-pad"
        value={staffNumber}
        onChangeText={setStaffNumber}
      />
      <PinEntry slots={[{ label: t('sales.managerPin'), value: pin, onChange: setPin }]} />
      <ErrorText>{error}</ErrorText>
      <Button
        title={confirmTitle}
        busy={busy}
        disabled={disabled || !staffNumber.trim() || !isValidPin(pin)}
        onPress={() => void approve()}
      />
    </View>
  );
}

/** POS-06: a discount on a line or on the sale, in naira or as a percentage of what it comes off. */
export function DiscountScreen({
  title,
  amountKobo,
  currentKobo,
  onApply,
  onBack,
}: {
  title: string;
  /** What the discount comes off. */
  amountKobo: bigint;
  currentKobo: bigint;
  onApply: (discountKobo: bigint) => void;
  onBack: () => void;
}) {
  const [text, setText] = useState(currentKobo > 0n ? naira(currentKobo) : '');
  const [error, setError] = useState<string | null>(null);
  const discount = text.trim() ? parseDiscount(text, amountKobo) : 0n;
  return (
    <Screen
      scroll
      title={title}
      subtitle={t('till.discount.of', { amount: naira(amountKobo) })}
      onBack={onBack}
      footer={
        <Button
          title={t('till.discount.apply')}
          onPress={() => {
            if (discount === null)
              return setError(t('till.discount.bad', { amount: naira(amountKobo) }));
            onApply(discount);
          }}
        />
      }
    >
      <AmountField
        label={t('till.discount.field')}
        keyboardType="default"
        value={text}
        onChangeText={(next) => {
          setText(next);
          setError(null);
        }}
      />
      {discount !== null && discount > 0n ? (
        <Line
          label={t('till.discount.title')}
          value={`−₦${naira(discount)}`}
          hint={`₦${naira(amountKobo - discount)}`}
        />
      ) : null}
      <ErrorText>{error}</ErrorText>
      {currentKobo > 0n ? (
        <Button title={t('till.discount.clear')} variant="secondary" onPress={() => onApply(0n)} />
      ) : null}
    </Screen>
  );
}

type VoidReason = (typeof TILL_VOID_REASONS)[number];

/**
 * POS-09: the sales of this till, newest first, each voidable while the till is open, with a reason
 * and a manager's PIN. A cashier's void always needs one (the matrix makes it "request only").
 */
export function TillSales({
  tillId,
  sales,
  isManager,
  checkManager,
  onVoid,
  onReturn,
  onBack,
  onReprint,
  onEmail,
}: {
  tillId: string;
  sales: readonly TillSaleState[];
  isManager: boolean;
  checkManager: CheckManager;
  onVoid: (
    sale: TillSaleState,
    reason: VoidReason,
    note: string | null,
    approvedBy: string | null,
  ) => Promise<void>;
  /** POS-09; left out where returns are not taken (POS-12, the forecourt). */
  onReturn?: () => void;
  onBack: () => void;
  /** POS-07: prints the sale's receipt again, marked REPRINT. */
  onReprint?: (sale: TillSaleState) => Promise<void>;
  /** POS-13: emails the sale's receipt to an address used for that receipt only. */
  onEmail?: (sale: TillSaleState, email: string) => Promise<void>;
}) {
  const [voiding, setVoiding] = useState<string | null>(null);
  const [emailing, setEmailing] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState<VoidReason | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = sales.filter((sale) => sale.tillId === tillId);
  const ready = reason !== null && (reason !== 'other' || note.trim() !== '');

  const confirm = async (sale: TillSaleState, approvedBy: string | null) => {
    if (!reason) return;
    setBusy(true);
    setError(null);
    try {
      await onVoid(sale, reason, note.trim() || null, approvedBy);
      setVoiding(null);
    } catch (failure) {
      setError(failed(failure));
    } finally {
      setBusy(false);
    }
  };

  const send = async (sale: TillSaleState) => {
    if (!onEmail) return;
    const address = receiptEmail(email);
    if (!address) return setError(t('till.email.bad'));
    setBusy(true);
    setError(null);
    try {
      await onEmail(sale, address);
      setEmailing(null);
    } catch (failure) {
      setError(failed(failure));
    } finally {
      setBusy(false);
    }
  };

  const emailForm = (sale: TillSaleState) => (
    <View style={local.form}>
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
      <Button title={t('till.email.send')} busy={busy} onPress={() => void send(sale)} />
      <ErrorText>{error}</ErrorText>
      <Button
        title={t('common.cancel')}
        variant="secondary"
        disabled={busy}
        onPress={() => setEmailing(null)}
      />
    </View>
  );

  const form = (sale: TillSaleState) => (
    <View style={local.form}>
      <Choices
        heading
        across={1}
        label={t('till.void.why')}
        options={TILL_VOID_REASONS.map((each) => ({
          value: each,
          title: t(`till.voidReason.${each}`),
        }))}
        value={reason}
        onChange={setReason}
      />
      <Field
        label={t(reason === 'other' ? 'common.otherReason' : 'common.note')}
        maxLength={300}
        value={note}
        onChangeText={setNote}
      />
      {isManager ? (
        <Button
          title={t('till.void.confirm')}
          variant="destructive"
          busy={busy}
          disabled={!ready}
          onPress={() => void confirm(sale, null)}
        />
      ) : (
        <ManagerPin
          checkManager={checkManager}
          confirmTitle={t('till.void.confirm')}
          disabled={!ready}
          onApproved={(managerId) => confirm(sale, managerId)}
        />
      )}
      <ErrorText>{error}</ErrorText>
      <Button
        title={t('common.cancel')}
        variant="secondary"
        disabled={busy}
        onPress={() => setVoiding(null)}
      />
    </View>
  );

  return (
    <Screen
      scroll
      title={t('till.sales.title')}
      onBack={onBack}
      backDisabled={busy}
      footer={
        onReturn ? (
          <Button title={t('till.return.button')} variant="secondary" onPress={onReturn} />
        ) : undefined
      }
    >
      {mine.length === 0 ? <Text style={ui.note}>{t('till.sales.none')}</Text> : null}
      {mine.map((sale) => {
        const state = sale.voided
          ? t('till.sales.voided')
          : sale.returned
            ? t('till.sales.returned')
            : sale.pending
              ? t('till.sales.pending')
              : undefined;
        return (
          <Card key={sale.id}>
            <Line
              label={t('till.sales.row', {
                receipt: sale.receiptNo,
                time: formatLagosTime(new Date(sale.soldAt)),
              })}
              value={`₦${naira(sale.totalKobo)}`}
              hint={state}
            />
            {voiding === sale.id ? (
              form(sale)
            ) : emailing === sale.id ? (
              emailForm(sale)
            ) : (
              <View style={local.actions}>
                {!sale.voided && !sale.returned ? (
                  <Button
                    title={t('till.void.button')}
                    label={`${t('till.void.button')} ${sale.receiptNo}`}
                    variant="secondary"
                    slim
                    onPress={() => {
                      setVoiding(sale.id);
                      setEmailing(null);
                      setReason(null);
                      setNote('');
                      setError(null);
                    }}
                  />
                ) : null}
                {onReprint && !sale.voided ? (
                  <Button
                    title={t('till.print.reprint')}
                    label={`${t('till.print.reprint')} ${sale.receiptNo}`}
                    variant="secondary"
                    slim
                    onPress={() => void onReprint(sale)}
                  />
                ) : null}
                {onEmail && !sale.voided ? (
                  <Button
                    title={t('till.email.button')}
                    label={`${t('till.email.button')} ${sale.receiptNo}`}
                    variant="secondary"
                    slim
                    onPress={() => {
                      setEmailing(sale.id);
                      setVoiding(null);
                      setEmail('');
                      setError(null);
                    }}
                  />
                ) : null}
              </View>
            )}
          </Card>
        );
      })}
    </Screen>
  );
}

type ReturnReason = (typeof TILL_RETURN_REASONS)[number];
type Condition = 'saleable' | 'damaged';

/** What a return saves: the contract's columns, and the refund the server works out again. */
export interface ReturnToSave {
  saleId: string;
  reason: ReturnReason;
  note: string | null;
  refundMethod: TillPaymentMethod;
  refundKobo: bigint;
  vatKobo: bigint;
  approvedBy: string | null;
  lines: { id: string; sale_line_id: string; quantity_milli: string; condition: Condition }[];
}

const ONE = 1000n;
const left = (line: ReceiptLine) => line.quantityMilli - line.returnedMilli;

/** POS-09: the refund of what is coming back, line by line, as the server works it out. */
export function returnTotals(
  receipt: ReceiptForReturn,
  back: Readonly<Record<string, bigint>>,
): { refundKobo: bigint; vatKobo: bigint } {
  let refundKobo = 0n;
  let vatKobo = 0n;
  for (const line of receipt.lines) {
    const quantity = back[line.id] ?? 0n;
    if (quantity <= 0n) continue;
    const refund = returnRefund(line, quantity);
    if (!refund) continue;
    refundKobo += refund.refundKobo;
    vatKobo += refund.vatKobo;
  }
  return { refundKobo, vatKobo };
}

/** POS-06, POS-09: a free item the customer keeps that the goods coming back no longer earn. */
export interface FreeItemToAsk {
  lineId: string;
  name: string;
  unitName: string;
  quantityMilli: bigint;
}

/**
 * POS-06, POS-09: the buy-X-get-Y free items a return takes the reason away from. The goods left after
 * it earn fewer free items, by the promotion's own rule, than the customer keeps. It is a note only:
 * the cashier asks for them back, and the return goes on either way.
 */
// TODO(PRD-GAP): POS-09 is silent on a return that un-earns a free item. Meanwhile the cashier is asked
// to get it back and nothing blocks the refund; the free item is not taken off the refund.
export function freeItemsToAsk(
  receipt: ReceiptForReturn,
  back: Readonly<Record<string, bigint>>,
  promotions: readonly StationPromotion[],
): FreeItemToAsk[] {
  const kept = (line: ReceiptLine) => left(line) - (back[line.id] ?? 0n);
  const asks: FreeItemToAsk[] = [];
  for (const free of receipt.lines) {
    if (!free.promotionId || free.withFuel || kept(free) <= 0n) continue;
    // A promotion stopped since is no longer on the phone: its rule is unknown, so nothing is asked.
    const promotion = promotions.find((each) => each.id === free.promotionId);
    if (!promotion || promotion.kind !== 'buy_x_get_y' || !promotion.productId) continue;
    const bought = receipt.lines.filter(
      (line) => !line.promotionId && line.productId === promotion.productId,
    );
    if (!bought.some((line) => (back[line.id] ?? 0n) > 0n)) continue;
    const boughtMilli = bought.reduce(
      (sum, line) => sum + (kept(line) * line.factorMilli) / ONE,
      0n,
    );
    const earned = buyXGetYFreeMilli(promotion, boughtMilli);
    const extra = (kept(free) * free.factorMilli) / ONE - earned;
    if (extra <= 0n) continue;
    asks.push({
      lineId: free.id,
      name: free.name,
      unitName: free.unitName,
      quantityMilli: (extra * ONE) / free.factorMilli,
    });
  }
  return asks;
}

/**
 * POS-09: goods back against a receipt on this phone, all or part of it, refunded in cash or as the
 * sale was paid; a manager's PIN above the cashier's return limit.
 */
export function ReturnScreen({
  store,
  Camera,
  returnLimitKobo,
  isManager,
  checkManager,
  onSave,
  onBack,
  server,
  promotions = [],
}: {
  store: Pick<TillStore, 'receipt'>;
  /** POS-09: scans the QR code of the receipt; without it the number is typed. */
  Camera?: BarcodeCamera;
  /** POS-06: the station's promotions, to see a free item a return no longer earns. */
  promotions?: readonly StationPromotion[];
  /** POS-09: an older receipt from the server; left out when signed in offline. */
  server?: ServerReceipt;
  returnLimitKobo: bigint;
  isManager: boolean;
  checkManager: CheckManager;
  onSave: (saved: ReturnToSave) => Promise<void>;
  onBack: () => void;
}) {
  const [number, setNumber] = useState('');
  const [receipt, setReceipt] = useState<ReceiptForReturn | null>(null);
  const [back, setBack] = useState<Record<string, bigint>>({});
  const [conditions, setConditions] = useState<Record<string, Condition>>({});
  const [reason, setReason] = useState<ReturnReason | null>(null);
  const [note, setNote] = useState('');
  const [method, setMethod] = useState<TillPaymentMethod>('cash');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [scanning, setScanning] = useState(false);

  const find = async (typed = number) => {
    const wanted = typed.trim();
    if (!wanted) return;
    setError(null);
    let found: ReceiptForReturn | null;
    try {
      found = await store.receipt(wanted, server);
    } catch {
      // The server could not be reached: an older receipt needs a connection.
      return setError(t('till.return.needsConnection', { receipt: wanted }));
    }
    if (!found)
      return setError(
        t(server ? 'till.return.notFound' : 'till.return.needsConnection', { receipt: wanted }),
      );
    if (found.voided) return setError(t('till.return.voided', { receipt: found.receiptNo }));
    if (found.pending) return setError(t('till.return.pending', { receipt: found.receiptNo }));
    if (found.lines.every((line) => left(line) <= 0n))
      return setError(t('till.return.allBack', { receipt: found.receiptNo }));
    setReceipt(found);
    setBack({});
    setConditions({});
    setReason(null);
    setNote('');
    setMethod('cash');
  };

  if (scanning && Camera)
    return (
      <Camera
        receipt
        onCancel={() => setScanning(false)}
        onScanned={(code) => {
          setScanning(false);
          const scanned = scannedReceiptNo(code);
          if (!scanned) return setError(t('till.return.notReceipt'));
          setNumber(scanned);
          void find(scanned);
        }}
      />
    );
  if (!receipt)
    return (
      <Screen
        scroll
        title={t('till.return.title')}
        onBack={onBack}
        footer={
          <Button
            title={t('till.return.find')}
            disabled={!number.trim()}
            onPress={() => void find()}
          />
        }
      >
        {Camera ? (
          <Button
            title={t('till.return.scan')}
            variant="secondary"
            onPress={() => {
              setError(null);
              setScanning(true);
            }}
          />
        ) : null}
        <Field
          label={t('till.return.receipt')}
          autoCapitalize="characters"
          autoCorrect={false}
          autoFocus
          value={number}
          onChangeText={(next) => {
            setNumber(next);
            setError(null);
          }}
          // A hand scanner types the code and Enter.
          onSubmitEditing={() => void find()}
        />
        <ErrorText>{error}</ErrorText>
      </Screen>
    );

  const totals = returnTotals(receipt, back);
  const chosen = receipt.lines.filter((line) => (back[line.id] ?? 0n) > 0n);
  const ready = chosen.length > 0 && reason !== null && (reason !== 'other' || note.trim() !== '');
  const asks = freeItemsToAsk(receipt, back, promotions);
  const needsManager = !isManager && refundNeedsManager(totals.refundKobo, returnLimitKobo);
  const methods: TillPaymentMethod[] = [
    'cash',
    ...(['card', 'transfer'] as const).filter((each) => receipt.methods.includes(each)),
  ];

  const save = async (approvedBy: string | null) => {
    if (!reason) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        saleId: receipt.saleId,
        reason,
        note: note.trim() || null,
        refundMethod: method,
        refundKobo: totals.refundKobo,
        vatKobo: totals.vatKobo,
        approvedBy,
        lines: chosen.map((line) => ({
          id: newId(),
          sale_line_id: line.id,
          quantity_milli: (back[line.id] ?? 0n).toString(),
          condition: conditions[line.id] ?? 'saleable',
        })),
      });
      showMessage(t('till.return.done', { amount: naira(totals.refundKobo) }));
    } catch (failure) {
      setError(failed(failure));
    } finally {
      setBusy(false);
    }
  };
  const confirmTitle = t('till.return.confirm', { amount: naira(totals.refundKobo) });

  return (
    <Screen
      scroll
      title={t('till.return.title')}
      subtitle={receipt.receiptNo}
      onBack={() => setReceipt(null)}
      backDisabled={busy}
      footer={
        needsManager ? undefined : (
          <Button
            title={confirmTitle}
            busy={busy}
            disabled={!ready}
            onPress={() => void save(null)}
          />
        )
      }
    >
      {receipt.lines.map((line) => {
        const quantity = back[line.id] ?? 0n;
        const most = left(line);
        const set = (next: bigint) =>
          setBack({ ...back, [line.id]: next < 0n ? 0n : next > most ? most : next });
        return (
          <Card key={line.id}>
            <Line
              label={line.name}
              value={`₦${naira(line.netKobo)}`}
              hint={t('till.return.sold', {
                quantity: formatQuantity(line.quantityMilli),
                unit: unitNameFor(line.quantityMilli, line.unitName),
                back: formatQuantity(line.returnedMilli),
              })}
            />
            {most > 0n ? (
              <>
                <View style={local.row}>
                  <Button
                    title="−"
                    label={`${t('till.less')}, ${line.name}`}
                    variant="secondary"
                    slim
                    disabled={quantity <= 0n}
                    onPress={() => set(quantity - ONE)}
                  />
                  <Text style={[ui.body, local.grow]}>
                    {t('till.return.back', {
                      quantity: formatQuantity(quantity),
                      unit: unitNameFor(quantity, line.unitName),
                    })}
                  </Text>
                  <Button
                    title="+"
                    label={`${t('till.more')}, ${line.name}`}
                    variant="secondary"
                    slim
                    disabled={quantity >= most}
                    onPress={() => set(quantity + ONE)}
                  />
                </View>
                {quantity > 0n ? (
                  <Choices
                    label={t('till.return.condition')}
                    value={conditions[line.id] ?? 'saleable'}
                    onChange={(next) => setConditions({ ...conditions, [line.id]: next })}
                    options={[
                      { value: 'saleable' as const, title: t('till.return.saleable') },
                      { value: 'damaged' as const, title: t('till.return.damaged') },
                    ]}
                  />
                ) : null}
              </>
            ) : null}
          </Card>
        );
      })}
      <Choices
        heading
        across={1}
        label={t('till.return.why')}
        options={TILL_RETURN_REASONS.map((each) => ({
          value: each,
          title: t(`till.returnReason.${each}`),
        }))}
        value={reason}
        onChange={setReason}
      />
      <Field
        label={t(reason === 'other' ? 'common.otherReason' : 'common.note')}
        maxLength={300}
        value={note}
        onChangeText={setNote}
      />
      <Choices
        label={t('till.return.refundBy')}
        across={3}
        value={method}
        onChange={setMethod}
        options={methods.map((value) => ({ value, title: t(`method.${value}`) }))}
      />
      <Notice tone="ok">
        <Text style={local.refund}>
          {t('till.return.refund')} ₦{naira(totals.refundKobo)}
        </Text>
      </Notice>
      {asks.map((ask) => (
        <Notice key={ask.lineId}>
          <Text style={ui.body}>
            {t('till.return.freeBack', {
              quantity: formatQuantity(ask.quantityMilli),
              unit: unitNameFor(ask.quantityMilli, ask.unitName),
              name: ask.name,
            })}
          </Text>
        </Notice>
      ))}
      {chosen.length === 0 ? <Text style={ui.note}>{t('till.return.nothing')}</Text> : null}
      {needsManager ? (
        <ManagerPin
          checkManager={checkManager}
          confirmTitle={confirmTitle}
          disabled={!ready || busy}
          onApproved={(managerId) => save(managerId)}
        />
      ) : null}
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}

const local = StyleSheet.create({
  form: { gap: 8, marginTop: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  grow: { flex: 1, textAlign: 'center' },
  refund: { fontSize: 22, color: colors.ink, fontWeight: '700' },
});
