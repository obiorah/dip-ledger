import { useEffect, useState } from 'react';
import type { RecentGoodsReceipts } from '@dip-ledger/contracts';
import { Text, View } from 'react-native';
import {
  formatNaira,
  formatQuantity,
  parseNaira,
  parseQuantity,
  quantityWithUnit,
} from '@dip-ledger/domain';
import { t, type StringKey } from '../i18n';
import { formatLagosTime } from '../screens/NeedsAttentionScreen';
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
import {
  leftToReceiveMilli,
  linesWaiting,
  type NewReceipt,
  type NewReceiptLine,
} from './receive-saves';
import type {
  OrderLineState,
  OrderState,
  ReceiptState,
  StockItem,
  StockSnapshot,
} from './stock-store';
import { itemMatches, itemTitle } from './stock-store';

/** A line as typed on the form. */
interface DraftLine {
  key: string;
  orderLine: OrderLineState | null;
  productId: string;
  productName: string;
  trackExpiry: boolean;
  units: StockItem['units'];
  unitId: string | null;
  quantityText: string;
  costText: string;
  batchNo: string;
  expiresOn: string;
}

const STATUS_KEYS = {
  posted: 'stock.receive.status.posted',
  pending_approval: 'stock.receive.status.pending_approval',
  rejected: 'stock.receive.status.rejected',
  reversed: 'stock.receive.status.reversed',
} as const satisfies Record<string, StringKey>;

function statusText(status: string): string {
  return t(STATUS_KEYS[status as keyof typeof STATUS_KEYS] ?? STATUS_KEYS.posted);
}

const EXPIRY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** The line's unit as chosen, or the order line's. */
function unitOf(line: DraftLine) {
  if (line.orderLine)
    return {
      id: line.orderLine.unitId,
      name: line.orderLine.unitName,
      factorMilli: line.orderLine.factorMilli,
    };
  return line.units.find((unit) => unit.id === line.unitId) ?? line.units[0]!;
}

/** What the line will send, or why not; null when its quantity is left empty (not received). */
function lineOf(line: DraftLine): NewReceiptLine | { problem: string } | null {
  if (line.quantityText.trim() === '') return null;
  const quantityMilli = parseQuantity(line.quantityText.trim());
  if (quantityMilli === null) return { problem: t('stock.receive.badQuantity') };
  if (quantityMilli === 0n) return null;
  const unitCostKobo = parseNaira(line.costText.trim());
  if (unitCostKobo === null) return { problem: t('stock.receive.badCost') };
  const expiresOn = line.expiresOn.trim();
  // INV-09: an item that tracks expiry needs its date; the server refuses it otherwise.
  if (line.trackExpiry && !EXPIRY.test(expiresOn)) return { problem: t('stock.receive.badExpiry') };
  const unit = unitOf(line);
  return {
    orderLineId: line.orderLine?.id ?? null,
    productId: line.productId,
    unitId: unit.id,
    factorMilli: unit.factorMilli,
    quantityMilli,
    unitCostKobo,
    batchNo: line.trackExpiry && line.batchNo.trim() ? line.batchNo.trim() : null,
    expiresOn: line.trackExpiry ? expiresOn : null,
  };
}

const isLine = (value: ReturnType<typeof lineOf>): value is NewReceiptLine =>
  value !== null && !('problem' in value);

/**
 * INV-03, INV-04: goods received at this station, against an order sent to the supplier or without one. The
 * storekeeper types what came and what it cost; the goods enter stock when the receipt reaches the server,
 * at the time it was saved here. A line more than 10% above its order waits for a manager's approval, and the
 * goods stay on the premises, not in stock, until then.
 */
export function ReceiveScreen({
  snapshot,
  onSave,
  serverReceipts,
  onBack,
}: {
  snapshot: StockSnapshot;
  /** Saves the receipt; true when it waits for approval. */
  onSave: (receipt: NewReceipt, orderLines: readonly OrderLineState[]) => Promise<boolean>;
  /**
   * INV-03 (CTO, 1 Jan): the station's recent receipts read live from the server (ADR 0011), nothing
   * written to the phone; undefined offline. The sync rules send a device only its own receipts.
   */
  serverReceipts?: () => Promise<RecentGoodsReceipts>;
  onBack: () => void;
}) {
  const [live, setLive] = useState<ReceiptState[] | null>(null);
  // Read once when the screen opens: the parent passes a new function on every render.
  const [ask] = useState(() => serverReceipts);
  useEffect(() => {
    if (!ask) return;
    let gone = false;
    ask().then(
      (answer) => {
        if (!gone) setLive(answer.receipts.map((receipt) => ({ ...receipt, pending: false })));
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [ask]);
  const receipts = recentReceipts(snapshot.receipts, live);
  const [view, setView] = useState<{ kind: 'list' } | { kind: 'form'; orderId: string | null }>({
    kind: 'list',
  });

  if (view.kind === 'form') {
    const order = view.orderId
      ? snapshot.orders.find((each) => each.id === view.orderId)
      : undefined;
    return (
      <ReceiveForm
        snapshot={snapshot}
        order={order ?? null}
        onSave={async (receipt) => {
          const waits = await onSave(receipt, order?.lines ?? []);
          showMessage(waits ? t('stock.receive.savedWaits') : t('stock.receive.saved'));
          setView({ kind: 'list' });
        }}
        onBack={() => setView({ kind: 'list' })}
      />
    );
  }

  return (
    <Screen
      title={t('stock.receive.title')}
      scroll
      onBack={onBack}
      footer={
        <Button
          title={t('stock.receive.withoutOrder')}
          variant="secondary"
          disabled={snapshot.stationId === null}
          onPress={() => setView({ kind: 'form', orderId: null })}
        />
      }
    >
      {snapshot.stationId === null ? (
        <Notice>
          <Text style={styles.body}>{t('stock.noLocal')}</Text>
        </Notice>
      ) : null}
      <SectionHeading>{t('stock.receive.orders')}</SectionHeading>
      {snapshot.orders.length === 0 ? (
        <Text style={styles.note}>{t('stock.receive.noOrders')}</Text>
      ) : null}
      {snapshot.orders.map((order) => (
        <Card key={order.id} style={{ gap: 4 }}>
          <Text style={styles.body}>
            {t('stock.receive.order', { number: order.number, supplier: order.supplierName })}
          </Text>
          {order.expectedOn ? (
            <Text style={styles.note}>
              {t('stock.receive.expected', { date: order.expectedOn })}
            </Text>
          ) : null}
          <Text style={styles.note}>
            {t(order.lines.length === 1 ? 'stock.receive.oneLine' : 'stock.receive.lines', {
              count: order.lines.length,
            })}
          </Text>
          <Button
            title={t('stock.receive.againstOrder')}
            hint={order.number}
            variant="secondary"
            slim
            onPress={() => setView({ kind: 'form', orderId: order.id })}
          />
        </Card>
      ))}
      <SectionHeading>{t('stock.receive.recent')}</SectionHeading>
      {receipts.length === 0 ? <Text style={styles.note}>{t('stock.receive.none')}</Text> : null}
      {live === null ? <Text style={styles.note}>{t('stock.receive.olderOnline')}</Text> : null}
      {receipts.map((receipt) => (
        <Card key={receipt.id} style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={[styles.body, { flex: 1 }]}>
              {t('stock.receive.receiptOf', {
                supplier: receipt.supplierName,
                order: receipt.orderNumber ?? t('stock.receive.noOrder'),
              })}
            </Text>
            {receipt.pending ? (
              <Chip tone="wait">{t('stock.notSynced')}</Chip>
            ) : (
              <Chip tone={receipt.status === 'posted' ? 'closed' : 'wait'}>
                {statusText(receipt.status)}
              </Chip>
            )}
          </View>
          <Text style={styles.note}>
            {t(receipt.lineCount === 1 ? 'stock.receive.atOne' : 'stock.receive.at', {
              time: receipt.receivedAt ? formatLagosTime(new Date(receipt.receivedAt)) : '',
              count: receipt.lineCount,
            })}
          </Text>
          {receipt.pending && receipt.status === 'pending_approval' ? (
            <Text style={styles.note}>{t('stock.receive.waits')}</Text>
          ) : null}
        </Card>
      ))}
    </Screen>
  );
}

/** The server's list with what this device has not uploaded yet (or the server has not returned) first. */
function recentReceipts(device: ReceiptState[], live: ReceiptState[] | null): ReceiptState[] {
  if (live === null) return device;
  const onServer = new Set(live.map((receipt) => receipt.id));
  const mine = new Map(device.map((receipt) => [receipt.id, receipt]));
  const merged = [
    ...device.filter((receipt) => receipt.pending || !onServer.has(receipt.id)),
    ...live.filter((receipt) => !mine.get(receipt.id)?.pending),
  ];
  return merged.sort((a, b) =>
    a.receivedAt === b.receivedAt ? 0 : a.receivedAt < b.receivedAt ? 1 : -1,
  );
}

let nextKey = 0;
const keyOf = () => `line-${++nextKey}`;

function linesOfOrder(order: OrderState, items: StockItem[]): DraftLine[] {
  return order.lines.map((line) => {
    const left = leftToReceiveMilli(line);
    return {
      key: keyOf(),
      orderLine: line,
      productId: line.productId,
      productName: line.productName,
      trackExpiry: items.find((item) => item.id === line.productId)?.trackExpiry ?? false,
      units: [],
      unitId: line.unitId,
      quantityText: left > 0n ? formatQuantity(left) : '',
      costText: formatNaira(line.unitCostKobo).replace(/,/g, ''),
      batchNo: '',
      expiresOn: '',
    };
  });
}

function ReceiveForm({
  snapshot,
  order,
  onSave,
  onBack,
}: {
  snapshot: StockSnapshot;
  order: OrderState | null;
  onSave: (receipt: NewReceipt) => Promise<void>;
  onBack: () => void;
}) {
  const [supplierId, setSupplierId] = useState<string | null>(
    order?.supplierId ?? (snapshot.suppliers.length === 1 ? snapshot.suppliers[0]!.id : null),
  );
  const [lines, setLines] = useState<DraftLine[]>(() =>
    order ? linesOfOrder(order, snapshot.items) : [],
  );
  const [invoiceNo, setInvoiceNo] = useState('');
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (key: string, patch: Partial<DraftLine>) =>
    setLines((all) => all.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const read = lines.map(lineOf);
  const problem = read.find((value) => value !== null && 'problem' in value) as
    { problem: string } | undefined;
  const ready = read.filter(isLine);
  const orderLines = order?.lines ?? [];
  // INV-04 (CTO, 29 Dec): parts of one order line (two expiry dates) are checked on their sum.
  const waiting = linesWaiting(
    read.map((value) => (value !== null && isLine(value) ? value : null)),
    orderLines,
  );
  const waits = waiting.some(Boolean);
  // INV-04 (CTO, 1 Jan): a second expiry card of one order line shows what is left after the other cards.
  const leftAfterOthers = (line: DraftLine, index: number): bigint => {
    if (!line.orderLine) return 0n;
    // What is typed on the other cards counts at once, before their expiry date or cost is filled in.
    const others = lines.reduce((sum, other, at) => {
      if (at === index || other.orderLine?.id !== line.orderLine!.id) return sum;
      return sum + (parseQuantity(other.quantityText.trim()) ?? 0n);
    }, 0n);
    const left = leftToReceiveMilli(line.orderLine) - others;
    return left > 0n ? left : 0n;
  };
  const canSave = supplierId !== null && ready.length > 0 && !problem;

  const query = search.trim().toLowerCase();
  const matches =
    query.length === 0 ? [] : snapshot.items.filter((item) => itemMatches(item, query)).slice(0, 6);

  const save = async () => {
    if (!canSave || supplierId === null) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        supplierId,
        orderId: order?.id ?? null,
        supplierInvoiceNo: invoiceNo.trim() || null,
        note: note.trim() || null,
        lines: ready,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  return (
    <Screen
      title={
        order
          ? t('stock.receive.formTitle', { number: order.number })
          : t('stock.receive.formTitleFree')
      }
      subtitle={order?.supplierName}
      scroll
      onBack={onBack}
      backDisabled={busy}
      footer={
        <Button
          title={t('stock.receive.save')}
          busy={busy}
          disabled={!canSave}
          onPress={() => void save()}
        />
      }
    >
      {order === null ? (
        snapshot.suppliers.length === 0 ? (
          <Text style={styles.note}>{t('stock.receive.noSuppliers')}</Text>
        ) : (
          <Choices
            label={t('stock.receive.supplier')}
            across={1}
            options={snapshot.suppliers.map((supplier) => ({
              value: supplier.id,
              title: supplier.name,
            }))}
            value={supplierId}
            onChange={setSupplierId}
          />
        )
      ) : null}
      <Field label={t('stock.receive.invoiceNo')} value={invoiceNo} onChangeText={setInvoiceNo} />
      {/* TODO(PRD-GAP): the typed cost is taken to include VAT (CTO default, 28 Dec); the form says so. */}
      <Text style={styles.note}>{t('stock.receive.costNote')}</Text>

      {lines.map((line, index) => {
        const unit = unitOf(line);
        const value = read[index];
        const lineProblem = value && 'problem' in value ? value.problem : null;
        return (
          <Card key={line.key} tone={waiting[index] ? 'needs' : 'plain'} style={{ gap: 4 }}>
            <Text style={styles.body}>{line.productName}</Text>
            {line.orderLine ? (
              <>
                <FigureRow
                  label={t('stock.receive.ordered')}
                  value={quantityWithUnit(line.orderLine.quantityMilli, unit.name)}
                />
                {line.orderLine.receivedBaseMilli > 0n ? (
                  <FigureRow
                    label={t('stock.receive.receivedSoFar')}
                    value={quantityWithUnit(
                      (line.orderLine.receivedBaseMilli * 1000n) / line.orderLine.factorMilli,
                      unit.name,
                    )}
                  />
                ) : null}
                <FigureRow
                  label={t('stock.receive.left')}
                  value={quantityWithUnit(leftAfterOthers(line, index), unit.name)}
                />
                <Text style={styles.note}>
                  {t('stock.receive.orderPrice', {
                    amount: `₦${formatNaira(line.orderLine.unitCostKobo)}`,
                    unit: unit.name,
                  })}
                </Text>
              </>
            ) : line.units.length > 1 ? (
              <Choices
                label={t('stock.receive.unit')}
                options={line.units.map((each) => ({
                  value: each.id ?? '',
                  title: each.name,
                }))}
                value={line.unitId ?? ''}
                onChange={(id) => change(line.key, { unitId: id === '' ? null : id })}
              />
            ) : null}
            <Field
              label={t('stock.receive.quantity', { unit: unit.name })}
              keyboardType="decimal-pad"
              value={line.quantityText}
              onChangeText={(text) => change(line.key, { quantityText: text })}
            />
            <Field
              label={t('stock.receive.cost', { unit: unit.name })}
              keyboardType="decimal-pad"
              value={line.costText}
              onChangeText={(text) => change(line.key, { costText: text })}
            />
            {line.trackExpiry ? (
              <>
                <Field
                  label={t('stock.receive.batch')}
                  value={line.batchNo}
                  onChangeText={(text) => change(line.key, { batchNo: text })}
                />
                <Field
                  label={t('stock.receive.expiry')}
                  value={line.expiresOn}
                  onChangeText={(text) => change(line.key, { expiresOn: text })}
                />
              </>
            ) : null}
            {lineProblem ? <ErrorText>{lineProblem}</ErrorText> : null}
            {waiting[index] ? (
              <Text style={styles.note}>{t('stock.receive.lineWaits')}</Text>
            ) : null}
            {/* INV-09 (CTO, 29 Dec): one delivery may bring the item with two expiry dates. */}
            {line.trackExpiry ? (
              <Button
                title={t('stock.receive.anotherExpiry')}
                hint={line.productName}
                variant="text"
                slim
                onPress={() =>
                  setLines((all) => {
                    const at = all.findIndex((each) => each.key === line.key);
                    const part: DraftLine = {
                      ...line,
                      key: keyOf(),
                      quantityText: '',
                      batchNo: '',
                      expiresOn: '',
                    };
                    return [...all.slice(0, at + 1), part, ...all.slice(at + 1)];
                  })
                }
              />
            ) : null}
            {line.orderLine === null ||
            lines
              .slice(0, index)
              .some(
                (each) => each.orderLine !== null && each.orderLine.id === line.orderLine!.id,
              ) ? (
              <Button
                title={t('stock.receive.remove')}
                hint={line.productName}
                variant="text"
                slim
                onPress={() => setLines((all) => all.filter((each) => each.key !== line.key))}
              />
            ) : null}
          </Card>
        );
      })}

      {order === null ? (
        <>
          <Field label={t('stock.receive.search')} value={search} onChangeText={setSearch} />
          {query.length > 0 && matches.length === 0 ? (
            <Text style={styles.note}>{t('stock.receive.noMatch')}</Text>
          ) : null}
          {matches.map((item) => (
            <Button
              key={item.id}
              title={t('stock.receive.add', { item: itemTitle(item) })}
              variant="secondary"
              slim
              onPress={() => {
                setLines((all) => [
                  ...all,
                  {
                    key: keyOf(),
                    orderLine: null,
                    productId: item.id,
                    productName: item.name,
                    trackExpiry: item.trackExpiry,
                    units: item.units,
                    unitId: null,
                    quantityText: '',
                    costText: '',
                    batchNo: '',
                    expiresOn: '',
                  },
                ]);
                setSearch('');
              }}
            />
          ))}
        </>
      ) : null}

      <Field label={t('stock.receive.note')} value={note} onChangeText={setNote} />
      {waits ? (
        <Notice>
          <Text style={styles.body}>{t('stock.receive.waits')}</Text>
        </Notice>
      ) : null}
      {lines.length > 0 && ready.length === 0 && !problem ? (
        <Text style={styles.note}>{t('stock.receive.nothing')}</Text>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
    </Screen>
  );
}
