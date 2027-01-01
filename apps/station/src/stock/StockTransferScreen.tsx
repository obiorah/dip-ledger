import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  arrivalNeedsAsking,
  formatQuantity,
  parseQuantity,
  pluralUnitName,
  quantityWithUnit,
  unitNameFor,
} from '@dip-ledger/domain';
import { t } from '../i18n';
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
import type { StockItem, StockSnapshot, TransferState } from './stock-store';
import { itemMatches, itemTitle } from './stock-store';

/** INV-10: shop stock the phone sends to another station, each item in its base unit. */
export interface NewStockTransfer {
  toStationId: string;
  note: string;
  lines: { productId: string; quantityMilli: bigint }[];
}

/** INV-10: what arrived of each line of a transfer to this station; zero when none did. */
export interface NewStockArrival {
  transferId: string;
  note: string;
  lines: { lineId: string; receivedMilli: bigint }[];
}

/**
 * INV-10: the row the phone saves for the outbox. `sent_at` and `sent_by` only show it until it syncs: the
 * server takes the phone's station, the signed-in person and when the upload says it was made.
 */
export const stockTransferRow = (transfer: NewStockTransfer, userId: string) => (at: Date) => ({
  to_station_id: transfer.toStationId,
  note: transfer.note,
  lines: JSON.stringify(
    transfer.lines.map((line) => ({
      productId: line.productId,
      quantityMilli: line.quantityMilli.toString(),
    })),
  ),
  sent_at: at.toISOString(),
  sent_by: userId,
});

/** INV-10: the arrival's row; `arrived_at` only shows it until it syncs. */
export const stockArrivalRow = (arrival: NewStockArrival) => (at: Date) => ({
  transfer_id: arrival.transferId,
  note: arrival.note,
  lines: JSON.stringify(
    arrival.lines.map((line) => ({
      lineId: line.lineId,
      receivedMilli: line.receivedMilli.toString(),
    })),
  ),
  arrived_at: at.toISOString(),
});

/** INV-10: transfers on the way here whose arrival this phone may record. */
export const transfersArriving = (snapshot: StockSnapshot) =>
  snapshot.transfers.filter(
    (transfer) =>
      transfer.direction === 'in' &&
      !transfer.arrived &&
      transfer.lines.every((line) => line.id !== null),
  );

/** Items shown until the storekeeper types. */
const SHOWN = 20;

/**
 * INV-10 (P1.6 PR 5c): shop stock between the business's stations, on the phone, offline. Sending takes the
 * stock out of this station when it was saved here; recording the arrival puts what came into this station,
 * line by line, and a difference tells both stations' managers. Costs stay on the server: goods move at the
 * sender's average when they left.
 */
export function StockTransferScreen({
  snapshot,
  onSend,
  onArrive,
  onBack,
}: {
  snapshot: StockSnapshot;
  onSend: (transfer: NewStockTransfer) => Promise<void>;
  onArrive: (arrival: NewStockArrival) => Promise<void>;
  onBack: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [receiving, setReceiving] = useState<string | null>(null);
  const arriving = transfersArriving(snapshot);
  const incoming = snapshot.transfers.filter((transfer) => transfer.direction === 'in');
  const outgoing = snapshot.transfers.filter((transfer) => transfer.direction === 'out');
  const toReceive = receiving ? arriving.find((transfer) => transfer.id === receiving) : undefined;

  if (sending)
    return (
      <SendForm
        items={snapshot.items}
        destinations={snapshot.destinations}
        onSave={async (transfer) => {
          await onSend(transfer);
          showMessage(t('stock.transfer.saved'));
          setSending(false);
        }}
        onBack={() => setSending(false)}
      />
    );
  if (toReceive)
    return (
      <ArrivalForm
        transfer={toReceive}
        onSave={async (arrival) => {
          await onArrive(arrival);
          showMessage(t('stock.transfer.arrivalSaved'));
          setReceiving(null);
        }}
        onBack={() => setReceiving(null)}
      />
    );

  const mayReceive = new Set(arriving.map((transfer) => transfer.id));
  return (
    <Screen
      title={t('stock.transfer.title')}
      scroll
      onBack={onBack}
      footer={
        snapshot.stationId === null || snapshot.destinations.length === 0 ? undefined : (
          <Button title={t('stock.transfer.send')} onPress={() => setSending(true)} />
        )
      }
    >
      {snapshot.stationId === null ? (
        <Notice>
          <Text style={styles.body}>{t('stock.noLocal')}</Text>
        </Notice>
      ) : null}
      <Text style={styles.note}>{t('stock.transfer.how')}</Text>
      <SectionHeading>{t('stock.transfer.incoming')}</SectionHeading>
      {incoming.length === 0 ? (
        <Text style={styles.note}>{t('stock.transfer.noIncoming')}</Text>
      ) : null}
      {incoming.map((transfer) => (
        <TransferRow
          key={transfer.id}
          transfer={transfer}
          onReceive={mayReceive.has(transfer.id) ? () => setReceiving(transfer.id) : undefined}
        />
      ))}
      <SectionHeading>{t('stock.transfer.outgoing')}</SectionHeading>
      {outgoing.length === 0 ? (
        <Text style={styles.note}>{t('stock.transfer.noOutgoing')}</Text>
      ) : null}
      {outgoing.map((transfer) => (
        <TransferRow key={transfer.id} transfer={transfer} />
      ))}
      {snapshot.stationId !== null && snapshot.destinations.length === 0 ? (
        <Text style={styles.note}>{t('stock.transfer.noDestinations')}</Text>
      ) : null}
    </Screen>
  );
}

function TransferRow({ transfer, onReceive }: { transfer: TransferState; onReceive?: () => void }) {
  const where =
    transfer.direction === 'in'
      ? t('stock.transfer.from', { station: transfer.otherStation })
      : t('stock.transfer.to', { station: transfer.otherStation });
  return (
    <Card style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text style={[styles.body, { flex: 1 }]}>{where}</Text>
        {transfer.pending ? <Chip tone="wait">{t('stock.notSynced')}</Chip> : null}
        {transfer.arrived ? <Chip tone="wait">{t('stock.transfer.arrivedHere')}</Chip> : null}
      </View>
      <Text style={styles.note}>
        {t(transfer.lines.length === 1 ? 'stock.transfer.oneItem' : 'stock.transfer.items', {
          count: transfer.lines.length,
          time: transfer.sentAt ? formatLagosTime(new Date(transfer.sentAt)) : '',
        })}
      </Text>
      {transfer.lines.map((line, index) => (
        <Text key={line.id ?? `${line.productId}:${index}`} style={styles.note}>
          {`${line.productName} · ${quantityWithUnit(line.quantityMilli, line.unit)}`}
        </Text>
      ))}
      {transfer.note ? <Text style={styles.note}>{transfer.note}</Text> : null}
      {onReceive ? (
        <Button
          title={t('stock.transfer.receive')}
          hint={where}
          variant="secondary"
          slim
          onPress={onReceive}
        />
      ) : null}
    </Card>
  );
}

function SendForm({
  items,
  destinations,
  onSave,
  onBack,
}: {
  items: readonly StockItem[];
  destinations: readonly { id: string; name: string }[];
  onSave: (transfer: NewStockTransfer) => Promise<void>;
  onBack: () => void;
}) {
  const [toStationId, setToStationId] = useState<string | null>(
    destinations.length === 1 ? destinations[0]!.id : null,
  );
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const quantityOf = (productId: string) => {
    const text = (typed[productId] ?? '').trim();
    return text === '' ? null : parseQuantity(text);
  };
  const lines = chosen.map((productId) => ({ productId, quantityMilli: quantityOf(productId) }));
  const ready =
    toStationId !== null &&
    lines.length > 0 &&
    lines.every((line) => line.quantityMilli !== null && line.quantityMilli > 0n);

  const save = async () => {
    if (!ready || toStationId === null) {
      setError(t('stock.transfer.nothing'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave({
        toStationId,
        note: note.trim(),
        lines: lines.map((line) => ({
          productId: line.productId,
          quantityMilli: line.quantityMilli!,
        })),
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  const query = search.trim().toLowerCase();
  const matches =
    query === ''
      ? []
      : items
          .filter((each) => !chosen.includes(each.id) && itemMatches(each, query))
          .slice(0, SHOWN);

  return (
    <Screen
      title={t('stock.transfer.new')}
      scroll
      onBack={onBack}
      backDisabled={busy}
      footer={
        <Button
          title={t('stock.transfer.save')}
          busy={busy}
          disabled={!ready}
          onPress={() => void save()}
        />
      }
    >
      <Choices
        label={t('stock.transfer.destination')}
        options={destinations.map((station) => ({ value: station.id, title: station.name }))}
        value={toStationId}
        onChange={setToStationId}
      />
      {chosen.map((productId) => {
        const item = items.find((each) => each.id === productId);
        const text = (typed[productId] ?? '').trim();
        const quantity = quantityOf(productId);
        const bad = text !== '' && (quantity === null || quantity <= 0n);
        return (
          <Card key={productId} style={{ gap: 4 }}>
            <Text style={styles.body}>{item?.name ?? ''}</Text>
            <Field
              label={t('stock.transfer.quantity', { unit: pluralUnitName(item?.unit ?? '') })}
              value={typed[productId] ?? ''}
              onChangeText={(value) => setTyped({ ...typed, [productId]: value })}
              keyboardType="decimal-pad"
            />
            <ErrorText>{bad ? t('stock.transfer.badQuantity') : null}</ErrorText>
            <Button
              title={t('stock.transfer.remove')}
              hint={item?.name}
              variant="secondary"
              slim
              disabled={busy}
              onPress={() => setChosen(chosen.filter((each) => each !== productId))}
            />
          </Card>
        );
      })}
      <Field
        label={t('stock.transfer.find')}
        value={search}
        onChangeText={setSearch}
        autoCorrect={false}
        returnKeyType="search"
      />
      {query !== '' && matches.length === 0 ? (
        <Text style={styles.note}>{t('stock.receive.noMatch')}</Text>
      ) : null}
      {matches.map((each) => (
        <Button
          key={each.id}
          title={itemTitle(each)}
          variant="secondary"
          slim
          onPress={() => {
            setChosen([...chosen, each.id]);
            setSearch('');
          }}
        />
      ))}
      <Field label={t('stock.transfer.note')} maxLength={500} value={note} onChangeText={setNote} />
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}

function ArrivalForm({
  transfer,
  onSave,
  onBack,
}: {
  transfer: TransferState;
  onSave: (arrival: NewStockArrival) => Promise<void>;
  onBack: () => void;
}) {
  // What was sent, until the storekeeper types what came.
  const [typed, setTyped] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      transfer.lines.map((line) => [line.id!, formatQuantity(line.quantityMilli)]),
    ),
  );
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const receivedOf = (lineId: string) => {
    const text = (typed[lineId] ?? '').trim();
    return text === '' ? null : parseQuantity(text);
  };
  const lines = transfer.lines.map((line) => ({ line, receivedMilli: receivedOf(line.id!) }));
  const ready = lines.every(({ receivedMilli }) => receivedMilli !== null && receivedMilli >= 0n);
  const differs = lines.some(
    ({ line, receivedMilli }) => receivedMilli !== null && receivedMilli !== line.quantityMilli,
  );

  // INV-10 (CTO, 1 Jan): more than was sent, or nothing, is asked about once; never refused or held.
  const far = lines.filter(
    ({ line, receivedMilli }) =>
      receivedMilli !== null && arrivalNeedsAsking(line.quantityMilli, receivedMilli),
  );
  const [asking, setAsking] = useState(false);

  const save = async () => {
    if (!ready) return;
    if (far.length > 0 && !asking) {
      setAsking(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave({
        transferId: transfer.id,
        note: note.trim(),
        lines: lines.map(({ line, receivedMilli }) => ({
          lineId: line.id!,
          receivedMilli: receivedMilli!,
        })),
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  return (
    <Screen
      title={t('stock.transfer.arrivalTitle', { station: transfer.otherStation })}
      scroll
      onBack={onBack}
      backDisabled={busy}
      footer={
        asking ? (
          <View style={{ gap: 8 }}>
            <Button
              title={t('stock.transfer.recordIt')}
              busy={busy}
              disabled={!ready}
              onPress={() => void save()}
            />
            <Button
              title={t('stock.transfer.changeIt')}
              variant="secondary"
              disabled={busy}
              onPress={() => setAsking(false)}
            />
          </View>
        ) : (
          <Button
            title={t('stock.transfer.saveArrival')}
            busy={busy}
            disabled={!ready}
            onPress={() => void save()}
          />
        )
      }
    >
      {lines.map(({ line, receivedMilli }) => {
        const text = (typed[line.id!] ?? '').trim();
        const bad = text === '' || receivedMilli === null || receivedMilli < 0n;
        return (
          <Card key={line.id} style={{ gap: 4 }}>
            <Text style={styles.body}>{line.productName}</Text>
            <Text style={styles.note}>
              {t('stock.transfer.sent', {
                quantity: formatQuantity(line.quantityMilli),
                unit: unitNameFor(line.quantityMilli, line.unit),
              })}
            </Text>
            <Field
              label={t('stock.transfer.received', { unit: pluralUnitName(line.unit) })}
              value={typed[line.id!] ?? ''}
              onChangeText={(value) => {
                setTyped({ ...typed, [line.id!]: value });
                setAsking(false);
              }}
              keyboardType="decimal-pad"
            />
            <ErrorText>{bad ? t('stock.transfer.badReceived') : null}</ErrorText>
          </Card>
        );
      })}
      {asking && far.length > 0 ? (
        <Notice tone="warn">
          {far.map(({ line, receivedMilli }) => (
            <Text key={line.id} style={styles.body}>
              {t('stock.transfer.askFar', {
                sent: quantityWithUnit(line.quantityMilli, line.unit),
                received: formatQuantity(receivedMilli!),
              })}
            </Text>
          ))}
        </Notice>
      ) : null}
      {differs ? (
        <Notice tone="warn">
          <Text style={styles.body}>{t('stock.transfer.differs')}</Text>
        </Notice>
      ) : null}
      <Field
        label={t('stock.transfer.arrivalNote')}
        maxLength={500}
        value={note}
        onChangeText={setNote}
      />
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}
