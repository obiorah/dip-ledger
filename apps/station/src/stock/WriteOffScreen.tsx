import { useState } from 'react';
import { Text, View } from 'react-native';
import { formatQuantity, parseQuantity, pluralUnitName, unitNameFor } from '@dip-ledger/domain';
import { t } from '../i18n';
import { PhotoField, usePhotoCamera, type PhotoCameraComponent } from '../photos/PhotoCamera';
import type { TakenPhoto } from '../photos/photo-store';
import { formatLagosTime } from '../screens/NeedsAttentionScreen';
import {
  Button,
  Card,
  Chip,
  Choices,
  ErrorText,
  Field,
  Notice,
  Screen,
  SectionHeading,
  showMessage,
  styles,
} from '../ui';
import type { StockItem, StockSnapshot, WriteOffState } from './stock-store';
import { itemMatches, itemTitle } from './stock-store';

/** INV-07: the reasons, as in contracts WRITE_OFF_REASONS. */
export const WRITE_OFF_REASONS = ['damaged', 'expired', 'internal_use', 'theft', 'other'] as const;
export type WriteOffReason = (typeof WRITE_OFF_REASONS)[number];

const reasonLabel = (reason: string) =>
  t(
    `stock.writeOff.reason.${(WRITE_OFF_REASONS as readonly string[]).includes(reason) ? (reason as WriteOffReason) : 'other'}`,
  );

/** INV-07: a write-off as the phone saves it, in the item's base unit. */
export interface NewWriteOff {
  productId: string;
  quantityMilli: bigint;
  reason: WriteOffReason;
  note: string;
  /** An optional photo of the goods, queued after the write-off is saved. */
  photo: TakenPhoto | null;
}

/**
 * INV-07: the row the phone saves for the outbox. `requested_at` and `requested_by` only show it until it syncs:
 * the server takes the signed-in person and when the upload says it was made.
 */
export const writeOffRow = (writeOff: NewWriteOff, userId: string) => (at: Date) => ({
  product_id: writeOff.productId,
  quantity_milli: writeOff.quantityMilli.toString(),
  reason: writeOff.reason,
  note: writeOff.note,
  requested_at: at.toISOString(),
  requested_by: userId,
});

/** Items shown until the storekeeper types. */
const SHOWN = 20;

/**
 * INV-07 (P1.6 PR 5b): writing off shop stock on the phone, offline: the item, how many in its base unit, the
 * reason (a note for "Other") and an optional photo. The server dates it when it was made here and decides
 * it: within the station's limit it comes off stock at once; above it, for theft or with the cost missing, a
 * manager approves it in the back office. The value, the limit and average costs are not on the phone.
 */
export function WriteOffScreen({
  snapshot,
  onSave,
  onBack,
  Camera: given,
}: {
  snapshot: StockSnapshot;
  onSave: (writeOff: NewWriteOff) => Promise<void>;
  onBack: () => void;
  /** The camera for the goods' photo, else PhotoCameraContext's; without one there are none. */
  Camera?: PhotoCameraComponent;
}) {
  const context = usePhotoCamera();
  const Camera = given ?? context;
  const [adding, setAdding] = useState(false);

  if (adding)
    return (
      <WriteOffForm
        items={snapshot.items}
        Camera={Camera}
        onSave={async (writeOff) => {
          await onSave(writeOff);
          showMessage(t('stock.writeOff.saved'));
          setAdding(false);
        }}
        onBack={() => setAdding(false)}
      />
    );

  return (
    <Screen
      title={t('stock.writeOff.title')}
      scroll
      onBack={onBack}
      footer={
        snapshot.stationId === null ? undefined : (
          <Button title={t('stock.writeOff.add')} onPress={() => setAdding(true)} />
        )
      }
    >
      {snapshot.stationId === null ? (
        <Notice>
          <Text style={styles.body}>{t('stock.noLocal')}</Text>
        </Notice>
      ) : null}
      <Text style={styles.note}>{t('stock.writeOff.how')}</Text>
      <SectionHeading>{t('stock.writeOff.waiting')}</SectionHeading>
      {snapshot.writeOffs.length === 0 ? (
        <Text style={styles.note}>{t('stock.writeOff.none')}</Text>
      ) : null}
      {snapshot.writeOffs.map((writeOff) => (
        <WriteOffRow key={writeOff.id} writeOff={writeOff} />
      ))}
    </Screen>
  );
}

function WriteOffRow({ writeOff }: { writeOff: WriteOffState }) {
  return (
    <Card style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text style={[styles.body, { flex: 1 }]}>{writeOff.productName}</Text>
        {writeOff.pending ? (
          <Chip tone="wait">{t('stock.notSynced')}</Chip>
        ) : writeOff.status === 'pending_approval' ? (
          <Chip tone="wait">{t('stock.writeOff.waits')}</Chip>
        ) : null}
      </View>
      <Text style={styles.note}>
        {t('stock.writeOff.line', {
          quantity: formatQuantity(writeOff.quantityMilli),
          unit: unitNameFor(writeOff.quantityMilli, writeOff.unit),
          reason: reasonLabel(writeOff.reason),
        })}
      </Text>
      {writeOff.note ? <Text style={styles.note}>{writeOff.note}</Text> : null}
      {writeOff.requestedAt ? (
        <Text style={styles.note}>{formatLagosTime(new Date(writeOff.requestedAt))}</Text>
      ) : null}
    </Card>
  );
}

function WriteOffForm({
  items,
  Camera,
  onSave,
  onBack,
}: {
  items: readonly StockItem[];
  Camera: PhotoCameraComponent | null | undefined;
  onSave: (writeOff: NewWriteOff) => Promise<void>;
  onBack: () => void;
}) {
  const [search, setSearch] = useState('');
  const [productId, setProductId] = useState<string | null>(null);
  const [quantityText, setQuantityText] = useState('');
  const [reason, setReason] = useState<WriteOffReason | null>(null);
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<TakenPhoto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const item = productId ? items.find((each) => each.id === productId) : undefined;
  const typed = quantityText.trim();
  const quantityMilli = typed === '' ? null : parseQuantity(typed);
  const badQuantity = typed !== '' && (quantityMilli === null || quantityMilli <= 0n);
  const needsNote = reason === 'other' && note.trim() === '';
  const ready =
    item !== undefined &&
    quantityMilli !== null &&
    quantityMilli > 0n &&
    reason !== null &&
    !needsNote;

  const save = async () => {
    if (!ready || !item || quantityMilli === null || reason === null) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ productId: item.id, quantityMilli, reason, note: note.trim(), photo });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  const query = search.trim().toLowerCase();
  const matches = items.filter((each) => itemMatches(each, query)).slice(0, SHOWN);

  return (
    <Screen
      title={t('stock.writeOff.new')}
      scroll
      onBack={onBack}
      backDisabled={busy}
      footer={
        <Button
          title={t('stock.writeOff.save')}
          busy={busy}
          disabled={!ready}
          onPress={() => void save()}
        />
      }
    >
      {item ? (
        <Card style={{ gap: 4 }}>
          <Text style={styles.body}>{item.name}</Text>
          <Button
            title={t('stock.writeOff.change')}
            hint={item.name}
            variant="secondary"
            slim
            disabled={busy}
            onPress={() => setProductId(null)}
          />
        </Card>
      ) : (
        <>
          <Field
            label={t('stock.writeOff.find')}
            value={search}
            onChangeText={setSearch}
            autoCorrect={false}
            returnKeyType="search"
          />
          {matches.length === 0 ? (
            <Text style={styles.note}>{t('stock.receive.noMatch')}</Text>
          ) : null}
          {matches.map((each) => (
            <Button
              key={each.id}
              title={itemTitle(each)}
              variant="secondary"
              slim
              onPress={() => {
                setProductId(each.id);
                setSearch('');
              }}
            />
          ))}
        </>
      )}
      {item ? (
        <>
          <Field
            label={t('stock.writeOff.quantity', { unit: pluralUnitName(item.unit) })}
            value={quantityText}
            onChangeText={setQuantityText}
            keyboardType="decimal-pad"
            large
          />
          <ErrorText>{badQuantity ? t('stock.writeOff.badQuantity') : null}</ErrorText>
        </>
      ) : null}
      <Choices
        label={t('stock.writeOff.reason')}
        across={2}
        options={WRITE_OFF_REASONS.map((value) => ({
          value,
          title: reasonLabel(value),
        }))}
        value={reason}
        onChange={setReason}
      />
      <Field
        label={
          reason === 'other' ? t('stock.writeOff.noteNeeded') : t('stock.writeOff.noteOptional')
        }
        maxLength={500}
        value={note}
        onChangeText={setNote}
      />
      {Camera ? (
        <PhotoField
          label={t('stock.writeOff.photo')}
          photo={photo}
          onChange={setPhoto}
          Camera={Camera}
          disabled={busy}
        />
      ) : null}
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}
