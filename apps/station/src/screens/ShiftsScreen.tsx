import { Text, View } from 'react-native';
import { formatNaira } from '@dip-ledger/domain';
import { t } from '../i18n';
import { takings, type NozzleState, type ShiftState } from '../sync/shifts';
import { Button, Screen, styles } from '../ui';
import { varianceText } from './CashFigures';
import { formatLagos } from './NeedsAttentionScreen';

/** SHF-01, SHF-02: the shifts a person may see: an attendant their own, a manager the station's. */
export function ShiftsScreen({
  shifts,
  nozzles,
  wholeStation,
  mayOpen,
  onOpen,
  onSales,
  mayClose,
  onClose,
  repriced,
  onReadings,
  onVariance,
  onReports,
  onBack,
}: {
  shifts: readonly ShiftState[];
  nozzles: readonly NozzleState[];
  wholeStation: boolean;
  mayOpen: boolean;
  onOpen: () => void;
  onSales: (shift: ShiftState) => void;
  mayClose: boolean;
  onClose: (shift: ShiftState) => void;
  /** BR-SHF-05: ids of open shifts whose price changed, to enter the meters or put one right. */
  repriced: ReadonlySet<string>;
  onReadings: (shift: ShiftState) => void;
  /** SHF-11: look at a waiting variance, to decide it or count again. */
  onVariance: (shift: ShiftState) => void;
  /** SHF-13, SHF-15: closed shifts and the card terminals, for who manages the station's shifts. */
  onReports: () => void;
  onBack: () => void;
}) {
  return (
    <Screen
      scroll
      title={t('shifts.title')}
      subtitle={shifts.length > 0 ? undefined : t(wholeStation ? 'shifts.noneHere' : 'shifts.none')}
    >
      {shifts.map((shift) => {
        const { count, amountKobo } = takings(shift);
        const last = shift.counts[shift.counts.length - 1];
        const names = nozzles
          .filter((nozzle) => shift.nozzleIds.includes(nozzle.id))
          .map((nozzle) => nozzle.label);
        return (
          <View key={shift.id} style={{ gap: 6 }}>
            <Text style={styles.label}>
              {shift.attendantName ? `${shift.attendantName} · ` : ''}
              {names.join(', ')}
            </Text>
            <Text style={styles.note}>
              {t('shifts.since', { time: formatLagos(shift.openedAt.toISOString()) })}
            </Text>
            {shift.status === 'pending_approval' ? (
              <>
                <Text style={styles.note}>
                  {t(last?.decision ? 'shifts.sentBack' : 'shifts.waiting', {
                    variance: varianceText(last?.varianceKobo ?? 0n),
                  })}
                </Text>
                {wholeStation ? (
                  <Button
                    title={t('shifts.variance', { name: names.join(', ') })}
                    variant="secondary"
                    onPress={() => onVariance(shift)}
                  />
                ) : null}
              </>
            ) : shift.mode === 'totals' ? (
              <Text style={styles.note}>{t('shifts.totalsMode')}</Text>
            ) : (
              <>
                <Text style={styles.note}>
                  {t(count === 1 ? 'shifts.oneSale' : 'shifts.sales', {
                    count,
                    amount: formatNaira(amountKobo),
                  })}
                </Text>
                <Button
                  title={t('shifts.viewSales', { name: names.join(', ') })}
                  variant="secondary"
                  onPress={() => onSales(shift)}
                />
              </>
            )}
            {mayClose && repriced.has(shift.id) ? (
              <Button
                title={t('shifts.readings', { name: names.join(', ') })}
                variant="secondary"
                onPress={() => onReadings(shift)}
              />
            ) : null}
            {mayClose && shift.status === 'open' ? (
              <Button
                title={t('shifts.close', { name: names.join(', ') })}
                variant="secondary"
                onPress={() => onClose(shift)}
              />
            ) : null}
          </View>
        );
      })}
      {wholeStation ? (
        <Button title={t('shifts.reports')} variant="secondary" onPress={onReports} />
      ) : null}
      {mayOpen ? <Button title={t('shifts.open')} onPress={onOpen} /> : null}
      <Button title={t('common.back')} variant="secondary" onPress={onBack} />
    </Screen>
  );
}
