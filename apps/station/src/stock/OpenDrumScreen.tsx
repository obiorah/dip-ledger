import { useState } from 'react';
import { Text } from 'react-native';
import {
  formatQuantity,
  openedLitresMilli,
  parseQuantity,
  pluralUnitName,
  unitNameFor,
} from '@dip-ledger/domain';
import { t } from '../i18n';
import { formatLagosTime } from '../screens/NeedsAttentionScreen';
import {
  Button,
  Card,
  Choices,
  ErrorText,
  Field,
  Screen,
  SectionHeading,
  showMessage,
  styles,
} from '../ui';
import type { DrumState, StockSnapshot } from './stock-store';

/** BR-MRT-03: whole drums of one item, just opened. */
export interface NewDrumOpening {
  drum: DrumState;
  drumsMilli: bigint;
  note: string;
}

/** The row the phone saves for the outbox. `opened_at` only shows it: the server takes the upload's time. */
export const drumOpeningRow =
  ({ drum, drumsMilli, note }: NewDrumOpening) =>
  (at: Date) => ({
    product_id: drum.productId,
    drums_milli: drumsMilli.toString(),
    into_product_id: drum.intoProductId,
    litres_each_milli: drum.litresMilli.toString(),
    note,
    opened_at: at.toISOString(),
  });

const litres = (milli: bigint) => ({
  litres: formatQuantity(milli),
  unit: unitNameFor(milli, 'litre'),
});

/**
 * BR-MRT-03 (ADR 0037): a drum is opened, offline: which one and how many. What one turns into is set up on the web and
 * only shown here. What is in stock is not on the phone, so the server tells the managers of a drum the books did
 * not have.
 */
export function OpenDrumScreen({
  snapshot,
  onSave,
  onBack,
}: {
  snapshot: StockSnapshot;
  onSave: (opening: NewDrumOpening) => Promise<void>;
  onBack: () => void;
}) {
  const { drums, drumOpenings } = snapshot;
  const [chosen, setChosen] = useState<string | null>(null);
  const [quantityText, setQuantityText] = useState('1');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const drum = drums.length === 1 ? drums[0] : drums.find((each) => each.productId === chosen);
  const typed = parseQuantity(quantityText.trim());
  const drumsMilli = typed !== null && typed > 0n && typed % 1000n === 0n ? typed : null;

  const save = async () => {
    if (!drum || drumsMilli === null) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ drum, drumsMilli, note: note.trim() });
      showMessage(t('stock.drum.saved'));
      onBack();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  return (
    <Screen
      title={t('stock.drum.title')}
      scroll
      onBack={onBack}
      backDisabled={busy}
      footer={
        <Button
          title={t('stock.drum.save')}
          busy={busy}
          disabled={!drum || drumsMilli === null}
          onPress={() => void save()}
        />
      }
    >
      <Text style={styles.note}>{t('stock.drum.how')}</Text>
      {drums.length === 0 ? <Text style={styles.body}>{t('stock.drum.none')}</Text> : null}
      {drums.length > 0 ? (
        <Choices
          label={t('stock.drum.which')}
          options={drums.map((each) => ({
            value: each.productId,
            title: t('stock.drum.choice', { name: each.name, ...litres(each.litresMilli) }),
          }))}
          value={drum?.productId ?? null}
          onChange={setChosen}
        />
      ) : null}
      {drum ? (
        <>
          <Field
            label={t('stock.drum.quantity', { unit: pluralUnitName(drum.unit) })}
            value={quantityText}
            onChangeText={setQuantityText}
            keyboardType="number-pad"
            large
          />
          <ErrorText>{drumsMilli === null ? t('stock.drum.badQuantity') : null}</ErrorText>
          {drumsMilli !== null ? (
            <Text style={styles.body}>
              {t('stock.drum.becomes', {
                name: drum.intoName,
                ...litres(openedLitresMilli(drumsMilli, drum.litresMilli)),
              })}
            </Text>
          ) : null}
          <Text style={styles.note}>{t('stock.drum.notInStock')}</Text>
          <Field label={t('stock.drum.note')} maxLength={500} value={note} onChangeText={setNote} />
        </>
      ) : null}
      <ErrorText>{error}</ErrorText>
      {drumOpenings.length > 0 ? <SectionHeading>{t('stock.drum.waiting')}</SectionHeading> : null}
      {drumOpenings.map((each) => (
        <Card key={each.id} style={{ gap: 4 }}>
          <Text style={styles.body}>{each.name}</Text>
          <Text style={styles.note}>
            {t('stock.drum.becomes', { name: each.intoName, ...litres(each.litresMilli) })}
          </Text>
          {each.openedAt ? (
            <Text style={styles.note}>{formatLagosTime(new Date(each.openedAt))}</Text>
          ) : null}
        </Card>
      ))}
    </Screen>
  );
}
