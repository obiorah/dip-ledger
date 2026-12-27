import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  METER_MISMATCH_REASONS,
  type MeterMismatchReason,
  type ShiftOpeningNozzle,
} from '@dip-ledger/contracts';
import { formatMeter, meterReadingToMl } from '@dip-ledger/domain';
import { t } from '../i18n';
import { PhotoField, usePhotoCamera, type PhotoCameraComponent } from '../photos/PhotoCamera';
import type { TakenPhoto } from '../photos/photo-store';
import type { AttendantState, NozzleState, ShiftState } from '../sync/shifts';
import { Button, Choices, ErrorText, Field, Notice, Screen, styles } from '../ui';

interface Entry {
  /** The reading shown when the nozzle was picked; what was typed is compared with this one. */
  previous: string;
  meter: string;
  reason: MeterMismatchReason | null;
  note: string;
  /** NFR-22, SHF-01: an optional photo of the meter. */
  photo: TakenPhoto | null;
}

/** SHF-01: a meter photo taken while opening, for the nozzle it shows. */
export interface MeterPhoto {
  nozzleId: string;
  photo: TakenPhoto;
}

/**
 * SHF-01, BR-SHF-01, BR-SHF-03: pick the attendant (managers) and free nozzles, then check each opening
 * meter. One that differs from the last reading needs a reason. Saved on the device at once.
 */
export function OpenShiftScreen({
  self,
  attendants,
  forOthers,
  nozzles,
  shifts,
  onOpen,
  onBack,
  Camera: given,
}: {
  self: AttendantState;
  attendants: readonly AttendantState[];
  /** A manager opens shifts for anyone who sells here; an attendant only their own. */
  forOthers: boolean;
  nozzles: readonly NozzleState[];
  shifts: readonly ShiftState[];
  /** The meter photos are queued after the shift is saved, and never hold it back. */
  onOpen: (
    attendantId: string,
    nozzles: ShiftOpeningNozzle[],
    photos: MeterPhoto[],
  ) => Promise<unknown>;
  onBack: () => void;
  /** NFR-22: the camera for meter photos, else PhotoCameraContext's; without one there are none. */
  Camera?: PhotoCameraComponent;
}) {
  const context = usePhotoCamera();
  const Camera = given ?? context;
  const people = [...attendants.filter((person) => person.userId !== self.userId), self];
  const [attendant, setAttendant] = useState<string | null>(forOthers ? null : self.userId);
  const [entries, setEntries] = useState<Readonly<Record<string, Entry>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // SHF-11: the nozzles of a shift that only waits for approval are free.
  const inShift = new Set(
    shifts.filter((shift) => shift.status === 'open').flatMap((shift) => shift.nozzleIds),
  );
  // A nozzle taken by another device while this screen was open drops out of the choice.
  const chosen = nozzles.flatMap((nozzle) => {
    const entry = entries[nozzle.id];
    return entry && !inShift.has(nozzle.id) && !nozzle.outOfService ? [{ nozzle, entry }] : [];
  });
  const changed = ({ previous, meter }: Entry) =>
    meterReadingToMl(meter) !== meterReadingToMl(previous);
  const readable = (entry: Entry) => /^\d{1,12}(\.\d{1,2})?$/.test(entry.meter);
  const ready =
    attendant !== null &&
    chosen.length > 0 &&
    chosen.every(
      ({ entry }) =>
        readable(entry) &&
        (!changed(entry) ||
          (entry.reason !== null && (entry.reason !== 'other' || entry.note.trim() !== ''))),
    );

  const edit = (id: string, part: Partial<Entry>) =>
    setEntries((current) =>
      current[id] ? { ...current, [id]: { ...current[id], ...part } } : current,
    );
  const toggle = (id: string) =>
    setEntries((current) => {
      const { [id]: was, ...others } = current;
      const nozzle = nozzles.find((each) => each.id === id);
      if (was || !nozzle) return others;
      const { meterReading } = nozzle;
      return {
        ...current,
        [id]: {
          previous: meterReading,
          meter: meterReading,
          reason: null,
          note: '',
          photo: null,
        },
      };
    });

  const open = async () => {
    if (!attendant) return;
    setBusy(true);
    setError(null);
    try {
      await onOpen(
        attendant,
        chosen.map(({ nozzle, entry }) => ({
          nozzle_id: nozzle.id,
          previous_meter: entry.previous,
          opening_meter: entry.meter,
          ...(changed(entry) ? { reason: entry.reason, note: entry.note.trim() || null } : {}),
        })),
        chosen.flatMap(({ nozzle, entry }) =>
          entry.photo ? [{ nozzleId: nozzle.id, photo: entry.photo }] : [],
        ),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  return (
    <Screen
      onBack={onBack}
      backDisabled={busy}
      scroll
      title={t('open.title')}
      footer={
        <>
          <ErrorText>{error}</ErrorText>
          <Button
            title={t('open.confirm')}
            busy={busy}
            disabled={!ready}
            onPress={() => void open()}
          />
        </>
      }
    >
      {forOthers ? (
        <Choices
          label={t('open.attendant')}
          options={people.map((person) => ({ value: person.userId, title: person.name }))}
          value={attendant}
          onChange={setAttendant}
        />
      ) : null}
      {nozzles.length === 0 ? (
        <Text style={styles.note}>{t('open.noNozzles')}</Text>
      ) : (
        <Choices
          label={t('open.nozzles')}
          options={nozzles.map((nozzle) => {
            const why = inShift.has(nozzle.id)
              ? t('open.inShift')
              : nozzle.outOfService
                ? t('open.outOfService')
                : null;
            return {
              value: nozzle.id,
              title: nozzle.label,
              hint: why ?? nozzle.productName,
              disabled: why !== null,
            };
          })}
          value={chosen.map(({ nozzle }) => nozzle.id)}
          onChange={toggle}
        />
      )}
      {chosen.map(({ nozzle, entry }) => (
        <View key={nozzle.id} style={{ gap: 8 }}>
          <Field
            label={t('open.meter', { nozzle: nozzle.label })}
            keyboardType="decimal-pad"
            maxLength={15}
            value={entry.meter}
            onChangeText={(meter) => edit(nozzle.id, { meter: meter.trim() })}
          />
          <Text style={styles.note}>
            {t('open.lastReading', { meter: formatMeter(entry.previous) })}
          </Text>
          {Camera ? (
            <PhotoField
              label={t('photo.meter')}
              photo={entry.photo}
              onChange={(photo) => edit(nozzle.id, { photo })}
              Camera={Camera}
              disabled={busy}
            />
          ) : null}
          {!readable(entry) ? (
            <ErrorText>{t('open.badMeter')}</ErrorText>
          ) : changed(entry) ? (
            <Notice>
              <Choices
                label={t('open.why', { nozzle: nozzle.label })}
                across={1}
                options={METER_MISMATCH_REASONS.map((reason) => ({
                  value: reason,
                  title: t(`meterReason.${reason}`),
                }))}
                value={entry.reason}
                onChange={(reason) => edit(nozzle.id, { reason })}
              />
              <Field
                label={t(entry.reason === 'other' ? 'common.otherReason' : 'common.note')}
                maxLength={300}
                value={entry.note}
                onChangeText={(note) => edit(nozzle.id, { note })}
              />
            </Notice>
          ) : null}
        </View>
      ))}
    </Screen>
  );
}
