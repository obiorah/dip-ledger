import { useState } from 'react';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import {
  PAYMENT_METHODS,
  VOID_REASONS,
  type PaymentMethod,
  type VoidReason,
} from '@dip-ledger/contracts';
import {
  ATTENDANT_VOID_MS,
  correctedTime,
  formatNaira,
  formatVolume,
  isValidPin,
} from '@dip-ledger/domain';
import { ApiError, messageFor } from '../api';
import { t } from '../i18n';
import { PinEntry } from '../pin-pad';
import { takings, type NozzleState, type SaleState, type ShiftState } from '../sync/shifts';
import {
  Button,
  Card,
  Choices,
  colors,
  ErrorText,
  Field,
  PrivateField,
  Screen,
  styles,
  Switch,
} from '../ui';
import { body, figures } from '../type';
import { formatLagosTime } from './NeedsAttentionScreen';
import { unitShort } from './SellScreen';

type Paid = PaymentMethod | 'all';

const HOUR_MS = 3_600_000;

/**
 * The listed sales by the hour they were sold in, newest first. Lagos is a whole hour from UTC, so a UTC
 * hour is a Lagos hour.
 */
export function salesByHour(
  sales: readonly SaleState[],
): { hour: Date; count: number; data: SaleState[] }[] {
  const sections: { hour: Date; count: number; data: SaleState[] }[] = [];
  const newest = [...sales].sort((a, b) => b.soldAt.getTime() - a.soldAt.getTime());
  for (const sale of newest) {
    const hour = Math.floor(sale.soldAt.getTime() / HOUR_MS) * HOUR_MS;
    const last = sections[sections.length - 1];
    if (last && last.hour.getTime() === hour) {
      last.data.push(sale);
      last.count += 1;
    } else sections.push({ hour: new Date(hour), count: 1, data: [sale] });
  }
  return sections;
}

const salesCount = (count: number) =>
  count === 1 ? t('home.oneSaleCount') : t('home.salesCount', { count });

/**
 * SHF-06: every sale of one open shift, newest first and by the hour, voided ones too, in a list that
 * stays smooth with 600 of them; and voiding one. Tapping a sale opens the form under it. The attendant
 * may void within two minutes of the sale; after that a manager types their PIN. A void is a new record
 * beside the sale, never a change to it.
 */
export function SalesScreen({
  shift,
  nozzles,
  isManager,
  clockOffsetMs,
  checkManager,
  onVoid,
  onBack,
  now = Date.now,
  readOnly = false,
}: {
  shift: ShiftState;
  nozzles: readonly NozzleState[];
  /** The person signed in manages this station, so nobody else needs to approve. */
  isManager: boolean;
  clockOffsetMs: number | null;
  /** Checks a manager's PIN and answers who they are; throws when it is wrong or they may not. */
  checkManager: (staffNumber: string, pin: string) => Promise<string>;
  onVoid: (
    sale: SaleState,
    reason: VoidReason,
    note: string | null,
    approvedBy: string | null,
  ) => Promise<unknown>;
  onBack: () => void;
  now?: () => number;
  /**
   * SHF-15: a shift that waits for approval, shown to a manager or owner for reading: nothing is voided,
   * because the shift is no longer open.
   */
  readOnly?: boolean;
}) {
  const [paid, setPaid] = useState<Paid>('all');
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState<VoidReason | null>(null);
  const [note, setNote] = useState('');
  const [needsManager, setNeedsManager] = useState(false);
  const [staffNumber, setStaffNumber] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tooLate = (sale: SaleState) =>
    !isManager && correctedTime(now(), clockOffsetMs) - sale.soldAt.getTime() > ATTENDANT_VOID_MS;

  const start = (sale: SaleState) => {
    setVoiding(sale.id);
    setReason(null);
    setNote('');
    setStaffNumber('');
    setPin('');
    setError(null);
    setNeedsManager(tooLate(sale));
  };

  const confirm = async (sale: SaleState) => {
    if (!reason) return;
    // The two minutes may have run out while the reason was being picked.
    if (!needsManager && tooLate(sale)) {
      setNeedsManager(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const approvedBy = needsManager ? await checkManager(staffNumber, pin) : null;
      await onVoid(sale, reason, note.trim() || null, approvedBy);
      setVoiding(null);
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? messageFor(failure)
          : failure instanceof Error
            ? failure.message
            : t('common.notSaved'),
      );
    } finally {
      setPin('');
      setBusy(false);
    }
  };

  const shown = paid === 'all' ? shift.sales : shift.sales.filter((sale) => sale.method === paid);
  // Without voided sales; with All it is Home's figure to the kobo.
  const listed = takings(shift, paid === 'all' ? undefined : paid);
  const method = paid === 'all' ? null : t(`method.${paid}`).toLowerCase();

  const form = (sale: SaleState) => (
    <Card style={list.form}>
      <Choices
        heading
        across={1}
        label={t('sales.why')}
        options={VOID_REASONS.map((each) => ({ value: each, title: t(`voidReason.${each}`) }))}
        value={reason}
        onChange={setReason}
      />
      <Field
        label={t(reason === 'other' ? 'common.otherReason' : 'common.note')}
        maxLength={300}
        value={note}
        onChangeText={setNote}
      />
      {needsManager ? (
        <>
          <Text style={styles.note}>{t('sales.managerNeeded')}</Text>
          <PrivateField
            label={t('sales.managerNumber')}
            keyboardType="number-pad"
            value={staffNumber}
            onChangeText={setStaffNumber}
          />
          <PinEntry slots={[{ label: t('sales.managerPin'), value: pin, onChange: setPin }]} />
        </>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <Button
        title={t('sales.confirmVoid')}
        variant="destructive"
        busy={busy}
        disabled={
          !reason ||
          (reason === 'other' && !note.trim()) ||
          (needsManager && (!staffNumber.trim() || !isValidPin(pin)))
        }
        onPress={() => void confirm(sale)}
      />
      <Button
        title={t('common.cancel')}
        variant="secondary"
        disabled={busy}
        onPress={() => setVoiding(null)}
      />
    </Card>
  );

  const row = (sale: SaleState) => {
    const nozzle = nozzles.find((each) => each.id === sale.nozzleId);
    const amount = formatNaira(sale.amountKobo);
    const time = formatLagosTime(sale.soldAt);
    const litres = formatVolume(sale.quantityMilli);
    const unit = unitShort(nozzle?.unit ?? 'litre');
    const methodName = t(`method.${sale.method}`);
    const open = voiding === sale.id;
    const parts = (
      <>
        <View style={list.left}>
          <Text style={[list.text, sale.voided && list.gone]}>
            <Text style={[list.method, sale.voided && list.gone]}>{methodName}</Text>{' '}
            <Text style={list.slate}>
              {t('sales.line', { nozzle: nozzle?.label ?? '', litres, unit })}
            </Text>
          </Text>
          <Text style={list.slate}>{time}</Text>
          {sale.reference ? (
            <Text style={list.slate}>{t('sales.reference', { reference: sale.reference })}</Text>
          ) : null}
          {sale.voided ? (
            <Text style={list.voided}>
              {t('sales.voided', { reason: t(`voidReason.${sale.voided}`) })}
            </Text>
          ) : null}
        </View>
        <View style={list.right}>
          <Text style={[list.amount, sale.voided && list.gone]}>₦{amount}</Text>
        </View>
      </>
    );
    // The label is all a screen reader says of the row, so it carries the reference and the void too.
    const label = [
      t('sales.row', {
        method: methodName,
        amount,
        nozzle: nozzle?.label ?? '',
        litres,
        unit,
        time,
      }),
      sale.reference ? t('sales.reference', { reference: sale.reference }) : null,
      sale.voided ? t('sales.voided', { reason: t(`voidReason.${sale.voided}`) }) : null,
    ]
      .filter(Boolean)
      .join(', ');
    return (
      <View>
        {sale.voided || readOnly ? (
          // A voided sale stays in the list, struck through, and cannot be voided again.
          <View accessible accessibilityLabel={label} style={list.row}>
            {parts}
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ expanded: open, disabled: busy }}
            disabled={busy}
            onPress={() => (open ? setVoiding(null) : start(sale))}
            style={list.row}
          >
            {parts}
          </Pressable>
        )}
        {open ? form(sale) : null}
      </View>
    );
  };

  return (
    <Screen
      onBack={onBack}
      backDisabled={busy}
      fill
      title={t('sales.title')}
      subtitle={
        readOnly && shift.mode === 'totals'
          ? t('shiftSales.totalsMode')
          : shift.sales.length === 0
            ? t('sales.none')
            : readOnly
              ? t('shiftSales.readOnly')
              : (shift.attendantName ?? undefined)
      }
    >
      {shift.sales.length === 0 ? null : (
        <>
          <Switch
            label={t('sales.paidBy')}
            options={[
              { value: 'all' as Paid, title: t('sales.all') },
              ...PAYMENT_METHODS.map((each) => ({
                value: each as Paid,
                title: t(`method.${each}`),
              })),
            ]}
            value={paid}
            onChange={(next) => {
              setPaid(next);
              setVoiding(null);
            }}
          />
          <Card style={list.summary}>
            <Text style={styles.note}>
              {method === null
                ? salesCount(listed.count)
                : listed.count === 1
                  ? t('sales.oneBy', { method })
                  : t('sales.countBy', { count: listed.count, method })}
            </Text>
            <Text style={styles.large}>₦{formatNaira(listed.amountKobo)}</Text>
          </Card>
          <Text style={styles.note}>
            {!readOnly && shown.some((sale) => !sale.voided)
              ? t('sales.tip')
              : shown.length === 0
                ? t('sales.noneHere')
                : ''}
          </Text>
          <SectionList
            style={list.list}
            sections={salesByHour(shown)}
            keyExtractor={(sale) => sale.id}
            extraData={[voiding, reason, note, needsManager, staffNumber, pin, busy, error]}
            stickySectionHeadersEnabled={false}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={15}
            renderSectionHeader={({ section }) => (
              <View accessibilityRole="header" accessible style={list.hour}>
                <Text style={list.hourText}>
                  {t('sales.from', { time: formatLagosTime(section.hour) })}
                </Text>
                <Text style={styles.note}>{salesCount(section.count)}</Text>
              </View>
            )}
            renderItem={({ item }) => row(item)}
          />
        </>
      )}
    </Screen>
  );
}

const list = StyleSheet.create({
  list: { flex: 1 },
  summary: { backgroundColor: colors.paper, gap: 2 },
  hour: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 10, paddingBottom: 6 },
  hourText: { ...body(600), fontSize: 16, color: colors.ink },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 60,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: colors.lineSoft,
  },
  left: { flex: 1, minWidth: 0 },
  right: { alignItems: 'flex-end' },
  text: { ...body(), fontSize: 16, color: colors.ink },
  method: { ...body(600), fontSize: 16, color: colors.ink },
  slate: { ...body(), fontSize: 15, color: colors.slate },
  amount: { ...figures(500), fontSize: 16, color: colors.ink },
  gone: { color: colors.slate, textDecorationLine: 'line-through' },
  voided: { ...body(500), fontSize: 14, color: colors.over },
  form: { marginTop: 4, marginBottom: 14 },
});
