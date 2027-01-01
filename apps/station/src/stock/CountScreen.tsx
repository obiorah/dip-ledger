import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  formatQuantity,
  parseNaira,
  parseQuantity,
  pluralUnitName,
  unitNameFor,
} from '@dip-ledger/domain';
import { t } from '../i18n';
import { formatLagosTime } from '../screens/NeedsAttentionScreen';
import type { BarcodeCamera } from '../till/TillApp';
import {
  Button,
  Card,
  Chip,
  ErrorText,
  Field,
  Notice,
  Screen,
  SectionHeading,
  showMessage,
  styles,
} from '../ui';
import type { CountEntryState, CountItemState, CountState, StockSnapshot } from './stock-store';

/** INV-06: one figure as the phone saves it, in the item's base unit. */
export interface NewCountEntry {
  countId: string;
  productId: string;
  countedMilli: bigint;
  /** On an opening count only: the cost of one base unit, kobo, with VAT; null when not known. */
  unitCostKobo: bigint | null;
}

/** A list of a full count's items is long: this many show until the counter types or scans. */
const SHOWN = 30;

/** The counter's figure that stands for an item: their latest of round 1. */
export function ownFigure(item: CountItemState, userId: string): CountEntryState | null {
  const own = item.entries.filter((entry) => entry.countedBy === userId && entry.round === 1);
  return own.length === 0 ? null : own[own.length - 1]!;
}

function titleOf(count: CountState): string {
  if (count.kind === 'full') return t('stock.count.full');
  return count.categoryName
    ? t('stock.count.category', { category: count.categoryName })
    : t('stock.count.chosen');
}

/**
 * INV-05, INV-06: counting the shop's stock on the phone, offline. The counter picks an open count, then finds
 * each item by name, a scanner or the camera, and types what is there in its base unit. It is blind: the
 * phone holds neither what the books say nor another counter's figures. Each figure is saved with when it
 * was typed, so a sale during the count is not a difference (BR-MRT-05). Recounts and finishing the count
 * are done in the back office, where the differences are worked out.
 */
export function CountScreen({
  snapshot,
  userId,
  Camera,
  onSave,
  onBack,
}: {
  snapshot: StockSnapshot;
  /** The counter signed in: the figures shown are theirs only. */
  userId: string;
  Camera?: BarcodeCamera;
  onSave: (entry: NewCountEntry) => Promise<void>;
  onBack: () => void;
}) {
  const [countId, setCountId] = useState<string | null>(null);
  const count = countId ? snapshot.counts.find((each) => each.id === countId) : undefined;

  if (count)
    return (
      <CountItems
        count={count}
        userId={userId}
        Camera={Camera}
        onSave={onSave}
        onBack={() => setCountId(null)}
      />
    );

  return (
    <Screen title={t('stock.count.title')} scroll onBack={onBack}>
      {snapshot.stationId === null ? (
        <Notice>
          <Text style={styles.body}>{t('stock.noLocal')}</Text>
        </Notice>
      ) : null}
      <SectionHeading>{t('stock.count.open')}</SectionHeading>
      {snapshot.counts.length === 0 ? (
        <Text style={styles.note}>{t('stock.count.none')}</Text>
      ) : null}
      {snapshot.counts.map((each) => {
        const done = each.items.filter((item) => ownFigure(item, userId) !== null).length;
        return (
          <Card key={each.id} style={{ gap: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text style={[styles.body, { flex: 1 }]}>{titleOf(each)}</Text>
              {each.opening ? <Chip tone="wait">{t('stock.count.opening')}</Chip> : null}
              {each.doubleCount ? <Chip tone="closed">{t('stock.count.double')}</Chip> : null}
            </View>
            {each.note ? <Text style={styles.note}>{each.note}</Text> : null}
            {each.startedAt ? (
              <Text style={styles.note}>
                {t('stock.count.started', { time: formatLagosTime(new Date(each.startedAt)) })}
              </Text>
            ) : null}
            <Text style={styles.note}>
              {t('stock.count.progress', { done, total: each.items.length })}
            </Text>
            <Button
              title={t('stock.count.go')}
              hint={titleOf(each)}
              variant="secondary"
              slim
              onPress={() => setCountId(each.id)}
            />
          </Card>
        );
      })}
    </Screen>
  );
}

function CountItems({
  count,
  userId,
  Camera,
  onSave,
  onBack,
}: {
  count: CountState;
  userId: string;
  Camera?: BarcodeCamera;
  onSave: (entry: NewCountEntry) => Promise<void>;
  onBack: () => void;
}) {
  const [search, setSearch] = useState('');
  const [leftOnly, setLeftOnly] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [productId, setProductId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const byCode = (code: string) =>
    count.items.find((item) => item.barcodes.includes(code.trim())) ?? null;
  const open = (item: CountItemState | null) => {
    if (!item) {
      setProblem(t('stock.count.notInCount'));
      return;
    }
    setProblem(null);
    setProductId(item.productId);
  };

  const item = productId ? count.items.find((each) => each.productId === productId) : undefined;
  if (item)
    return (
      <CountItem
        count={count}
        item={item}
        own={ownFigure(item, userId)}
        onSave={async (entry) => {
          await onSave(entry);
          showMessage(
            t('stock.count.saved', {
              quantity: formatQuantity(entry.countedMilli),
              unit: unitNameFor(entry.countedMilli, item.unit),
              item: item.name,
            }),
          );
          setSearch('');
          setProductId(null);
        }}
        onBack={() => setProductId(null)}
      />
    );

  if (scanning && Camera)
    return (
      <Camera
        onScanned={(code) => {
          setScanning(false);
          open(byCode(code));
        }}
        onCancel={() => setScanning(false)}
      />
    );

  const query = search.trim().toLowerCase();
  const listed = count.items.filter(
    (each) =>
      (!leftOnly || ownFigure(each, userId) === null) &&
      (query.length === 0 ||
        each.name.toLowerCase().includes(query) ||
        each.barcodes.includes(search.trim())),
  );
  const shown = listed.slice(0, SHOWN);

  return (
    <Screen title={titleOf(count)} subtitle={count.note ?? undefined} scroll onBack={onBack}>
      <Notice tone="ok">
        <Text style={styles.body}>{t('stock.count.blind')}</Text>
      </Notice>
      <Field
        label={t('stock.count.find')}
        value={search}
        onChangeText={(text) => {
          setSearch(text);
          setProblem(null);
        }}
        autoCorrect={false}
        returnKeyType="search"
        // A scanner types the code and Enter: the item opens.
        onSubmitEditing={() => {
          const scanned = byCode(search);
          if (scanned) open(scanned);
        }}
      />
      {Camera ? (
        <Button
          title={t('stock.count.scan')}
          variant="secondary"
          slim
          onPress={() => setScanning(true)}
        />
      ) : null}
      <ErrorText>{problem}</ErrorText>
      <Button
        title={leftOnly ? t('stock.count.all') : t('stock.count.leftOnly')}
        variant="secondary"
        slim
        onPress={() => setLeftOnly((value) => !value)}
      />
      {listed.length === 0 ? <Text style={styles.note}>{t('stock.count.noMatch')}</Text> : null}
      {shown.map((each) => {
        const own = ownFigure(each, userId);
        return (
          <Card key={each.productId} style={{ gap: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={[styles.body, { flex: 1 }]}>{each.name}</Text>
              {own?.pending ? <Chip tone="wait">{t('stock.notSynced')}</Chip> : null}
            </View>
            <Text style={styles.note}>
              {own
                ? t('stock.count.yours', {
                    quantity: formatQuantity(own.countedMilli),
                    unit: unitNameFor(own.countedMilli, each.unit),
                  })
                : t('stock.count.left')}
            </Text>
            {each.waitingMilli > 0n ? <Waiting item={each} /> : null}
            {each.onTheWayMilli > 0n ? <OnTheWay item={each} /> : null}
            <Button
              title={t('stock.count.go')}
              hint={each.name}
              variant="secondary"
              slim
              onPress={() => open(each)}
            />
          </Card>
        );
      })}
      {listed.length > shown.length ? (
        <Text style={styles.note}>
          {t('stock.count.more', { count: listed.length - shown.length })}
        </Text>
      ) : null}
      <Text style={styles.note}>{t('stock.count.recount')}</Text>
    </Screen>
  );
}

/** INV-04, INV-05: goods waiting for approval are not in stock, so they are not counted (CTO, 29 Dec). */
function Waiting({ item }: { item: CountItemState }) {
  return (
    <Text style={styles.body}>
      {t('stock.count.waiting', {
        quantity: formatQuantity(item.waitingMilli),
        unit: unitNameFor(item.waitingMilli, item.unit),
      })}
    </Text>
  );
}

/** INV-10 (CTO, 29 Dec): goods on the way here are not in stock until their arrival is recorded. */
function OnTheWay({ item }: { item: CountItemState }) {
  return (
    <Text style={styles.body}>
      {t('stock.count.onTheWay', {
        quantity: formatQuantity(item.onTheWayMilli),
        unit: unitNameFor(item.onTheWayMilli, item.unit),
      })}
    </Text>
  );
}

function CountItem({
  count,
  item,
  own,
  onSave,
  onBack,
}: {
  count: CountState;
  item: CountItemState;
  own: CountEntryState | null;
  onSave: (entry: NewCountEntry) => Promise<void>;
  onBack: () => void;
}) {
  const [quantityText, setQuantityText] = useState('');
  const [costText, setCostText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typed = quantityText.trim();
  const countedMilli = typed === '' ? null : parseQuantity(typed);
  const costTyped = costText.trim();
  const unitCostKobo = !count.opening || costTyped === '' ? null : parseNaira(costTyped);
  const badQuantity = typed !== '' && countedMilli === null;
  const badCost = count.opening && costTyped !== '' && unitCostKobo === null;
  const canSave = countedMilli !== null && !badCost;

  const save = async () => {
    if (countedMilli === null || badCost) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        countId: count.id,
        productId: item.productId,
        countedMilli,
        unitCostKobo,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  return (
    <Screen
      title={item.name}
      subtitle={titleOf(count)}
      scroll
      onBack={onBack}
      backDisabled={busy}
      footer={
        <Button
          title={t('stock.count.save')}
          busy={busy}
          disabled={!canSave}
          onPress={() => void save()}
        />
      }
    >
      {item.waitingMilli > 0n ? (
        <Notice tone="warn">
          <Waiting item={item} />
        </Notice>
      ) : null}
      {item.onTheWayMilli > 0n ? (
        <Notice tone="warn">
          <OnTheWay item={item} />
        </Notice>
      ) : null}
      {own ? (
        <Text style={styles.note}>
          {t('stock.count.again', {
            quantity: formatQuantity(own.countedMilli),
            unit: unitNameFor(own.countedMilli, item.unit),
          })}
        </Text>
      ) : null}
      <Field
        label={t('stock.count.howMany', { unit: pluralUnitName(item.unit) })}
        value={quantityText}
        onChangeText={setQuantityText}
        keyboardType="decimal-pad"
        large
      />
      <ErrorText>{badQuantity ? t('stock.count.badQuantity') : null}</ErrorText>
      {count.opening ? (
        <>
          {/* TODO(PRD-GAP): the typed cost is taken to include VAT (CTO default, 28 Dec); the form says so. */}
          <Text style={styles.note}>{t('stock.count.costNote')}</Text>
          <Field
            label={t('stock.count.cost', { unit: item.unit })}
            value={costText}
            onChangeText={setCostText}
            keyboardType="decimal-pad"
          />
          <ErrorText>{badCost ? t('stock.count.badCost') : null}</ErrorText>
        </>
      ) : null}
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}
