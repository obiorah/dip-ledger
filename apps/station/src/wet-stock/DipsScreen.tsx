import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  correctedTime,
  dayDips,
  dipThatCounts,
  dipVolume,
  formatVolume,
  tradingDayOf,
  type DayDipPurpose,
} from '@dip-ledger/domain';
import { addDays, shortDay } from '../calendar';
import { PhotoField, usePhotoCamera, type PhotoCameraComponent } from '../photos/PhotoCamera';
import type { TakenPhoto } from '../photos/photo-store';
import { t } from '../i18n';
import { formatLagosTime } from '../screens/NeedsAttentionScreen';
import { unitShort } from '../screens/SellScreen';
import {
  Button,
  Card,
  Chip,
  Choices,
  ErrorText,
  Field,
  FigureRow,
  Notice,
  Screen,
  SectionHeading,
  showMessage,
  styles,
} from '../ui';
import type { DipState, TankState, WetStockSnapshot } from './wet-stock-store';

/** WET-01: the purposes a dip is taken for from this screen; deliveries and transfers take their own. */
type ScreenPurpose = DayDipPurpose | 'check';

/** What a dip writes on the device; the server works out the litres and the day again (BR-WET-01). */
export interface NewDip {
  tankId: string;
  purpose: ScreenPurpose;
  dipMm: number;
  waterMm: number | null;
  /** This phone's preview, shown until the server's row comes down. */
  volumeMilli: bigint;
  /** WET-01, NFR-22: an optional photo of the dipstick, queued after the dip is saved. */
  photo: TakenPhoto | null;
}

/** Whole millimetres as typed: "1250". Null when it is not. */
export function parseMm(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,6}$/.test(trimmed)) return null;
  return Number(trimmed);
}

/** WET-02: the station's tanks that need dips: every one not archived. */
export function activeTanks(snapshot: WetStockSnapshot): TankState[] {
  return snapshot.tanks.filter((tank) => !tank.archived);
}

/** WET-02: how many active tanks still need their opening dip today; Home shows it. */
export function openingDipsDue(snapshot: WetStockSnapshot, today: string): number {
  const tanks = activeTanks(snapshot).filter((tank) => tank.chart.length > 0);
  return dayDips(
    tanks.map((tank) => tank.id),
    snapshot.dips,
    today,
  ).filter((day) => day.opening === null).length;
}

const figures = (dip: DipState, tank: TankState) =>
  t('wet.dipFigures', {
    mm: dip.dipMm,
    quantity: dip.volumeMilli === null ? '–' : formatVolume(dip.volumeMilli),
    unit: unitShort(tank.unit),
  });

/**
 * WET-01, WET-02: the station's tanks with today's opening and closing dips, and a form to take one. The
 * litres come from the chart on this phone before saving; the server works them out again. A missing dip
 * is shown as missing, never estimated.
 */
export function DipsScreen({
  snapshot,
  tradingDayStart,
  clockOffsetMs,
  now = Date.now,
  onSave,
  onBack,
  Camera,
}: {
  snapshot: WetStockSnapshot;
  tradingDayStart: string;
  clockOffsetMs: number | null;
  now?: () => number;
  onSave: (dip: NewDip) => Promise<unknown>;
  onBack: () => void;
  /** NFR-22: the camera for dip photos, else PhotoCameraContext's; without one there are none. */
  Camera?: PhotoCameraComponent;
}) {
  const [dipping, setDipping] = useState<string | null>(null);
  const today = tradingDayOf(new Date(correctedTime(now(), clockOffsetMs)), tradingDayStart);
  const tank = snapshot.tanks.find((each) => each.id === dipping);
  if (tank)
    return (
      <DipForm
        tank={tank}
        dips={snapshot.dips}
        today={today}
        Camera={Camera}
        onSave={async (dip) => {
          await onSave(dip);
          showMessage(
            t('wet.dip.saved', {
              quantity: formatVolume(dip.volumeMilli),
              unit: unitShort(tank.unit),
            }),
          );
          setDipping(null);
        }}
        onBack={() => setDipping(null)}
      />
    );

  const tanks = activeTanks(snapshot);
  const yesterday = addDays(today, -1);
  return (
    <Screen
      title={t('wet.title')}
      subtitle={t('wet.subtitle', { day: shortDay(today) })}
      scroll
      onBack={onBack}
    >
      {snapshot.stationId === null ? <Notice>{t('wet.noLocal')}</Notice> : null}
      {snapshot.stationId !== null && tanks.length === 0 ? (
        <Text style={styles.note}>{t('wet.noTanks')}</Text>
      ) : null}
      {tanks.map((each) => {
        const opening = dipThatCounts(snapshot.dips, each.id, today, 'opening');
        const closing = dipThatCounts(snapshot.dips, each.id, today, 'closing');
        // A closing dip of yesterday the phone knows of, or "missing" when it has yesterday's opening.
        const hadYesterday = snapshot.dips.some(
          (dip) => dip.tankId === each.id && dip.tradingDay === yesterday,
        );
        const closedYesterday = dipThatCounts(snapshot.dips, each.id, yesterday, 'closing');
        const last = snapshot.dips.find((dip) => dip.tankId === each.id);
        const noChart = each.chart.length === 0;
        return (
          <Card key={each.id} tone={!noChart && !opening ? 'needs' : 'plain'} style={{ gap: 4 }}>
            <SectionHeading>{each.name}</SectionHeading>
            <Text style={styles.note}>
              {each.productName} ·{' '}
              {t('wet.capacity', {
                quantity: formatVolume(each.capacityMilli),
                unit: unitShort(each.unit),
              })}
            </Text>
            {noChart ? (
              <Text style={styles.note}>{t('wet.noChart')}</Text>
            ) : (
              <>
                <FigureRow
                  label={t('wet.opening')}
                  value={opening ? figures(opening, each) : t('wet.openingDue')}
                />
                <FigureRow
                  label={t('wet.closing')}
                  value={closing ? figures(closing, each) : t('wet.closingNotYet')}
                />
                {hadYesterday && !closedYesterday ? (
                  <Text style={styles.note}>
                    {t('wet.yesterdayMissing', { day: shortDay(yesterday) })}
                  </Text>
                ) : null}
                {last ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={[styles.note, { flex: 1 }]}>
                      {t('wet.last', {
                        time: formatLagosTime(new Date(last.dippedAt)),
                        mm: last.dipMm,
                        quantity: last.volumeMilli === null ? '–' : formatVolume(last.volumeMilli),
                        unit: unitShort(each.unit),
                      })}
                    </Text>
                    {last.pending ? <Chip tone="wait">{t('wet.notSynced')}</Chip> : null}
                  </View>
                ) : null}
                <View style={{ marginTop: 8 }}>
                  <Button
                    title={t('wet.take')}
                    variant={opening ? 'secondary' : 'primary'}
                    onPress={() => setDipping(each.id)}
                  />
                </View>
              </>
            )}
          </Card>
        );
      })}
    </Screen>
  );
}

function DipForm({
  tank,
  dips,
  today,
  onSave,
  onBack,
  Camera: given,
}: {
  tank: TankState;
  dips: readonly DipState[];
  today: string;
  onSave: (dip: NewDip) => Promise<void>;
  onBack: () => void;
  Camera?: PhotoCameraComponent;
}) {
  const context = usePhotoCamera();
  const Camera = given ?? context;
  const [photo, setPhoto] = useState<TakenPhoto | null>(null);
  const openingTaken = dipThatCounts(dips, tank.id, today, 'opening') !== null;
  const [purpose, setPurpose] = useState<ScreenPurpose | null>(openingTaken ? null : 'opening');
  const [mmText, setMmText] = useState('');
  const [waterText, setWaterText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mm = parseMm(mmText);
  const water = waterText.trim() ? parseMm(waterText) : null;
  const waterRight = !waterText.trim() || (water !== null && mm !== null && water <= mm);
  const volume = mm === null ? null : dipVolume(tank.chart, mm);
  const unit = unitShort(tank.unit);
  const takenAgain =
    purpose !== null &&
    purpose !== 'check' &&
    dipThatCounts(dips, tank.id, today, purpose) !== null;
  const ready = purpose !== null && volume?.ok === true && waterRight;

  const save = async () => {
    if (!ready || purpose === null || mm === null || !volume?.ok) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        tankId: tank.id,
        purpose,
        dipMm: mm,
        waterMm: waterText.trim() ? water : null,
        volumeMilli: volume.volumeMilli,
        photo,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  let problem: string | null = null;
  if (mmText.trim() && mm === null) problem = t('wet.dip.badMm');
  else if (volume && !volume.ok)
    problem =
      volume.reason === 'outside_chart'
        ? t('wet.dip.outside', { min: volume.minMm, max: volume.maxMm })
        : volume.reason === 'no_chart'
          ? t('wet.noChart')
          : t('wet.dip.badMm');
  else if (!waterRight) problem = t('wet.dip.badWater');

  return (
    <Screen
      title={t('wet.dip.title', { tank: tank.name })}
      subtitle={tank.productName}
      scroll
      onBack={onBack}
      backDisabled={busy}
      footer={
        <Button
          title={t('wet.dip.save')}
          busy={busy}
          disabled={!ready}
          onPress={() => void save()}
        />
      }
    >
      <Choices
        label={t('wet.dip.purpose')}
        across={3}
        options={[
          { value: 'opening', title: t('wet.dip.opening') },
          { value: 'closing', title: t('wet.dip.closing') },
          { value: 'check', title: t('wet.dip.check') },
        ]}
        value={purpose}
        onChange={setPurpose}
      />
      {takenAgain ? <Text style={styles.note}>{t('wet.dip.again')}</Text> : null}
      <Field
        label={t('wet.dip.mm')}
        keyboardType="number-pad"
        numeric
        large
        maxLength={6}
        value={mmText}
        onChangeText={setMmText}
      />
      <Field
        label={t('wet.dip.water')}
        keyboardType="number-pad"
        numeric
        // Walk finding 7: the same size as the dip, the other reading in millimetres.
        large
        maxLength={6}
        value={waterText}
        onChangeText={setWaterText}
      />
      <ErrorText>{problem ?? error}</ErrorText>
      {volume?.ok ? (
        <Card style={{ gap: 4 }}>
          <FigureRow
            strong
            label={t('wet.dip.volume')}
            value={`${formatVolume(volume.volumeMilli)} ${unit}`}
          />
          <Text style={styles.note}>{t('wet.dip.preview')}</Text>
        </Card>
      ) : null}
      {Camera ? (
        <PhotoField
          label={t('photo.dip')}
          photo={photo}
          onChange={setPhoto}
          Camera={Camera}
          disabled={busy}
        />
      ) : null}
    </Screen>
  );
}
