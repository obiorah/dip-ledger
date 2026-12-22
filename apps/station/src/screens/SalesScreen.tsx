import { useState } from 'react';
import { Text, View } from 'react-native';
import { VOID_REASONS, type VoidReason } from '@dip-ledger/contracts';
import {
  ATTENDANT_VOID_MS,
  correctedTime,
  formatNaira,
  formatQuantity,
  isValidPin,
} from '@dip-ledger/domain';
import { ApiError, messageFor } from '../api';
import { t } from '../i18n';
import { PinEntry } from '../pin-pad';
import type { NozzleState, SaleState, ShiftState } from '../sync/shifts';
import {
  BackButton,
  Button,
  Choices,
  colors,
  ErrorText,
  Field,
  PrivateField,
  Screen,
  styles,
} from '../ui';
import { formatLagos } from './NeedsAttentionScreen';
import { unitName } from './SellScreen';

/**
 * SHF-06: the sales of one open shift, and voiding one. The attendant may within two minutes of the sale;
 * after that a manager types their PIN. A void is a new record beside the sale, never a change to it.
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
}) {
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

  return (
    <Screen
      scroll
      title={t('sales.title')}
      subtitle={shift.sales.length === 0 ? t('sales.none') : (shift.attendantName ?? undefined)}
    >
      {shift.sales.map((sale) => {
        const nozzle = nozzles.find((each) => each.id === sale.nozzleId);
        const amount = formatNaira(sale.amountKobo);
        const time = formatLagos(sale.soldAt.toISOString());
        return (
          <View key={sale.id} style={{ gap: 6 }}>
            <Text style={styles.label}>
              ₦{amount} · {nozzle?.label ?? ''} · {time}
            </Text>
            <Text style={styles.note}>
              {t('sales.line', {
                litres: formatQuantity(sale.quantityMilli),
                unit: unitName(nozzle?.unit ?? 'litre'),
                method: t(`method.${sale.method}`),
              })}
            </Text>
            {sale.reference ? (
              <Text style={styles.note}>{t('sales.reference', { reference: sale.reference })}</Text>
            ) : null}
            {sale.voided ? (
              <Text style={[styles.note, { color: colors.over }]}>
                {t('sales.voided', { reason: t(`voidReason.${sale.voided}`) })}
              </Text>
            ) : voiding === sale.id ? (
              <>
                <Choices
                  label={t('sales.why')}
                  options={VOID_REASONS.map((each) => ({
                    value: each,
                    title: t(`voidReason.${each}`),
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
                {needsManager ? (
                  <>
                    <Text style={styles.note}>{t('sales.managerNeeded')}</Text>
                    <PrivateField
                      label={t('sales.managerNumber')}
                      keyboardType="number-pad"
                      value={staffNumber}
                      onChangeText={setStaffNumber}
                    />
                    <PinEntry
                      slots={[{ label: t('sales.managerPin'), value: pin, onChange: setPin }]}
                    />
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
              </>
            ) : (
              <Button
                title={t('sales.void', { amount })}
                variant="secondary"
                disabled={busy}
                onPress={() => start(sale)}
              />
            )}
          </View>
        );
      })}
      <BackButton title={t('common.back')} onPress={onBack} disabled={busy} />
    </Screen>
  );
}
