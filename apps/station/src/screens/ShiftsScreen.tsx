import { Text, View } from 'react-native';
import { formatNaira } from '@dip-ledger/domain';
import { t } from '../i18n';
import { takings, type NozzleState, type ShiftState } from '../sync/shifts';
import { Button, Screen, styles } from '../ui';
import { formatLagos } from './NeedsAttentionScreen';

/** SHF-01, SHF-02: the shifts a person may see: an attendant their own, a manager the station's. */
export function ShiftsScreen({
  shifts,
  nozzles,
  wholeStation,
  mayOpen,
  onOpen,
  onSales,
  onBack,
}: {
  shifts: readonly ShiftState[];
  nozzles: readonly NozzleState[];
  wholeStation: boolean;
  mayOpen: boolean;
  onOpen: () => void;
  onSales: (shift: ShiftState) => void;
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
            {shift.mode === 'totals' ? (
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
          </View>
        );
      })}
      {mayOpen ? <Button title={t('shifts.open')} onPress={onOpen} /> : null}
      <Button title={t('common.back')} variant="secondary" onPress={onBack} />
    </Screen>
  );
}
