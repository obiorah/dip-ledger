import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import {
  deliveryCheck,
  dipVolume,
  formatVolume,
  parseNaira,
  parseQuantity,
  soldDuringMilli,
  type DeliveryCheck,
} from '@dip-ledger/domain';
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
  Steps,
  showMessage,
  styles,
} from '../ui';
import { parseMm } from './DipsScreen';
import type {
  DeliveryDraft,
  DraftTank,
  NozzleState,
  TankState,
  WetStockSnapshot,
} from './wet-stock-store';

/** WET-03: a dip taken for a delivery; the server works out the litres again (BR-WET-01). */
export interface DeliveryDip {
  tankId: string;
  purpose: 'delivery_before' | 'delivery_after';
  dipMm: number;
  volumeMilli: bigint;
}

/** WET-03, WET-04: what confirming a delivery writes, after its dips after the discharge. */
export interface NewDelivery {
  draft: DeliveryDraft;
  tanks: {
    tankId: string;
    beforeDipId: string;
    afterDipId: string;
    nothingSold: boolean;
    meters: { nozzleId: string; before: string; after: string }[];
  }[];
  claimNote: string | null;
  productCostPerUnitKobo: bigint | null;
  freightKobo: bigint | null;
  otherCostsKobo: bigint | null;
  /** This phone's preview, shown until the server's row comes down (BR-WET-04). */
  receivedMilli: bigint;
  shortMilli: bigint;
}

/** A meter reading as typed: litres with at most 2 decimals (BR-NUM-03). */
const isMeter = (text: string) => /^\d{1,12}(\.\d{1,2})?$/.test(text.trim());

/** WET-03: tanks a delivery of this product can go into: active, with a chart. */
function tanksFor(snapshot: WetStockSnapshot, productId: string | null): TankState[] {
  return snapshot.tanks.filter(
    (tank) => !tank.archived && tank.chart.length > 0 && tank.productId === productId,
  );
}

/** BR-WET-04: the nozzles drawing from a tank, whose meters are read before and after. */
function nozzlesOf(snapshot: WetStockSnapshot, tankId: string): NozzleState[] {
  return snapshot.nozzles.filter((nozzle) => nozzle.tankId === tankId && !nozzle.archived);
}

const nozzleName = (nozzle: NozzleState) =>
  nozzle.pumpName ? `${nozzle.pumpName} ${nozzle.name}` : nozzle.name;

/**
 * WET-03 to WET-05, BR-WET-04: receiving a truck's delivery. The waybill and the dips before are saved when
 * the discharge starts, so the app may lock while the truck discharges; the dips after and the check of
 * received litres against the waybill finish it. The phone's figures are previews: the server works them
 * out again from its dips and charts.
 */
export function DeliveryScreen({
  snapshot,
  onStart,
  onConfirm,
  onCancel,
  onBack,
}: {
  snapshot: WetStockSnapshot;
  /** Saves the dips before and keeps the draft; resolves once both are on the device. */
  onStart: (draft: Omit<DeliveryDraft, 'tanks' | 'startedAt'>, tanks: StartTank[]) => Promise<void>;
  onConfirm: (delivery: Omit<NewDelivery, 'tanks'>, after: AfterTank[]) => Promise<void>;
  onCancel: () => Promise<void>;
  onBack: () => void;
}) {
  const [receiving, setReceiving] = useState(false);
  // Walk finding 3: once the discharge has started, the start form is done. Confirming or cancelling the
  // delivery clears the draft and comes back to the list, the new delivery on top.
  const started = snapshot.draft !== null;
  useEffect(() => {
    if (started) setReceiving(false);
  }, [started]);
  if (snapshot.draft)
    return (
      <AfterForm
        snapshot={snapshot}
        draft={snapshot.draft}
        onConfirm={onConfirm}
        onCancel={onCancel}
        onBack={onBack}
      />
    );
  if (receiving)
    return <StartForm snapshot={snapshot} onStart={onStart} onBack={() => setReceiving(false)} />;
  const productName = (id: string) =>
    snapshot.tanks.find((tank) => tank.productId === id)?.productName ?? '';
  const unitOf = (id: string) =>
    unitShort(snapshot.tanks.find((tank) => tank.productId === id)?.unit ?? 'litre');
  return (
    <Screen
      title={t('wet.delivery.title')}
      scroll
      onBack={onBack}
      footer={
        <Button
          title={t('wet.delivery.receive')}
          disabled={snapshot.stationId === null}
          onPress={() => setReceiving(true)}
        />
      }
    >
      {snapshot.stationId === null ? <Notice>{t('wet.noLocal')}</Notice> : null}
      <SectionHeading>{t('wet.delivery.recent')}</SectionHeading>
      {snapshot.deliveries.length === 0 ? (
        <Text style={styles.note}>{t('wet.delivery.none')}</Text>
      ) : null}
      {snapshot.deliveries.map((delivery) => (
        <Card key={delivery.id} style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={[styles.body, { flex: 1 }]}>
              {t('wet.delivery.item', {
                product: productName(delivery.productId),
                waybill: delivery.waybillNo,
                time: formatLagosTime(new Date(delivery.endedAt)),
              })}
            </Text>
            {delivery.pending ? <Chip tone="wait">{t('wet.notSynced')}</Chip> : null}
          </View>
          {delivery.receivedMilli !== null ? (
            <FigureRow
              label={t('wet.delivery.received')}
              value={`${formatVolume(delivery.receivedMilli)} ${unitOf(delivery.productId)}`}
            />
          ) : null}
          {/* WET-04: an over delivery reads "Over 3.2 L", as on step 3, never "Short −3.2 L" (walk, 30 Dec). */}
          {delivery.shortMilli !== null ? (
            <FigureRow
              label={delivery.shortMilli < 0n ? t('wet.delivery.over') : t('wet.delivery.short')}
              value={`${formatVolume(delivery.shortMilli < 0n ? -delivery.shortMilli : delivery.shortMilli)} ${unitOf(delivery.productId)}`}
            />
          ) : null}
        </Card>
      ))}
    </Screen>
  );
}

/** WET-03: a tank chosen when the discharge starts, with its dip and meters before. */
export interface StartTank {
  tankId: string;
  dipMm: number;
  volumeMilli: bigint;
  nothingSold: boolean;
  meters: { nozzleId: string; before: string }[];
}

/** WET-03: a tank's dip and meters after the discharge. */
export interface AfterTank {
  tankId: string;
  dipMm: number;
  volumeMilli: bigint;
  meters: { nozzleId: string; before: string; after: string }[];
}

type Sold = 'read' | 'nothing';

function StartForm({
  snapshot,
  onStart,
  onBack,
}: {
  snapshot: WetStockSnapshot;
  onStart: (draft: Omit<DeliveryDraft, 'tanks' | 'startedAt'>, tanks: StartTank[]) => Promise<void>;
  onBack: () => void;
}) {
  const products = [
    ...new Map(
      snapshot.tanks
        .filter((tank) => !tank.archived && tank.chart.length > 0)
        .map((tank) => [tank.productId, tank.productName]),
    ),
  ];
  const [step, setStep] = useState<0 | 1>(0);
  const [productId, setProductId] = useState<string | null>(
    products.length === 1 ? products[0]![0] : null,
  );
  const [text, setText] = useState({
    depot: '',
    supplier: '',
    waybillNo: '',
    truckNo: '',
    driverName: '',
    sealNumbers: '',
    waybill: '',
  });
  const [tankIds, setTankIds] = useState<string[]>([]);
  const [dips, setDips] = useState<Record<string, string>>({});
  const [sold, setSold] = useState<Record<string, Sold>>({});
  const [meters, setMeters] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tanks = tanksFor(snapshot, productId);
  const chosen = tanks.filter((tank) => tankIds.includes(tank.id));
  const waybillMilli = parseQuantity(text.waybill.trim());
  const unit = unitShort(tanks[0]?.unit ?? 'litre');
  const set = (key: keyof typeof text) => (value: string) => setText({ ...text, [key]: value });
  const waybillReady =
    productId !== null &&
    [text.depot, text.supplier, text.waybillNo, text.truckNo, text.driverName].every(
      (value) => value.trim().length > 0,
    ) &&
    waybillMilli !== null &&
    waybillMilli > 0n &&
    chosen.length > 0;

  const before = chosen.map((tank) => {
    const mm = parseMm(dips[tank.id] ?? '');
    const volume = mm === null ? null : dipVolume(tank.chart, mm);
    const nozzles = nozzlesOf(snapshot, tank.id);
    const reading = (sold[tank.id] ?? 'read') === 'read';
    const metersRight = !reading || nozzles.every((nozzle) => isMeter(meters[nozzle.id] ?? ''));
    return { tank, mm, volume, nozzles, reading, metersRight };
  });
  const beforeReady = before.every(
    (each) =>
      each.volume?.ok === true && each.metersRight && (!each.reading || each.nozzles.length > 0),
  );

  const start = async () => {
    if (!productId || waybillMilli === null || !beforeReady) return;
    setBusy(true);
    setError(null);
    try {
      await onStart(
        {
          productId,
          depot: text.depot.trim(),
          supplier: text.supplier.trim(),
          waybillNo: text.waybillNo.trim(),
          truckNo: text.truckNo.trim(),
          driverName: text.driverName.trim(),
          sealNumbers: text.sealNumbers.trim(),
          waybillMilli: waybillMilli.toString(),
        },
        before.map((each) => ({
          tankId: each.tank.id,
          dipMm: each.mm!,
          volumeMilli: each.volume?.ok ? each.volume.volumeMilli : 0n,
          nothingSold: !each.reading,
          meters: each.reading
            ? each.nozzles.map((nozzle) => ({
                nozzleId: nozzle.id,
                before: meters[nozzle.id]!.trim(),
              }))
            : [],
        })),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  if (step === 0)
    return (
      <Screen
        // Walk finding 2: a key of its own for each step, so the next one opens at the top.
        key="waybill"
        title={t('wet.delivery.receive')}
        subtitle={t('wet.delivery.waybillStep')}
        scroll
        onBack={onBack}
        footer={
          <Button
            title={t('wet.delivery.next')}
            disabled={!waybillReady}
            onPress={() => setStep(1)}
          />
        }
      >
        <Steps count={3} at={0} />
        {products.length === 0 ? <Text style={styles.note}>{t('wet.noTanks')}</Text> : null}
        {products.length > 1 ? (
          <Choices
            label={t('wet.delivery.product')}
            options={products.map(([id, name]) => ({ value: id, title: name }))}
            value={productId}
            onChange={(id) => {
              setProductId(id);
              setTankIds([]);
            }}
          />
        ) : null}
        <Field label={t('wet.delivery.depot')} value={text.depot} onChangeText={set('depot')} />
        <Field
          label={t('wet.delivery.supplier')}
          value={text.supplier}
          onChangeText={set('supplier')}
        />
        <Field
          label={t('wet.delivery.waybillNo')}
          value={text.waybillNo}
          onChangeText={set('waybillNo')}
        />
        <Field
          label={t('wet.delivery.truckNo')}
          value={text.truckNo}
          onChangeText={set('truckNo')}
        />
        <Field
          label={t('wet.delivery.driver')}
          value={text.driverName}
          onChangeText={set('driverName')}
        />
        <Field
          label={t('wet.delivery.seals')}
          value={text.sealNumbers}
          onChangeText={set('sealNumbers')}
        />
        <Field
          label={t('wet.delivery.waybillQuantity', { unit })}
          keyboardType="decimal-pad"
          value={text.waybill}
          onChangeText={set('waybill')}
        />
        {tanks.length > 0 ? (
          <Choices
            label={t('wet.delivery.tanks')}
            across={1}
            options={tanks.map((tank) => ({
              value: tank.id,
              title: tank.name,
              hint: t('wet.capacity', {
                quantity: formatVolume(tank.capacityMilli),
                unit: unitShort(tank.unit),
              }),
            }))}
            value={tankIds}
            onChange={(id) =>
              setTankIds(
                tankIds.includes(id) ? tankIds.filter((each) => each !== id) : [...tankIds, id],
              )
            }
          />
        ) : null}
      </Screen>
    );

  return (
    <Screen
      key="before"
      title={t('wet.delivery.receive')}
      subtitle={t('wet.delivery.beforeStep')}
      scroll
      onBack={() => setStep(0)}
      backDisabled={busy}
      footer={
        <Button
          title={t('wet.delivery.start')}
          busy={busy}
          disabled={!beforeReady}
          onPress={() => void start()}
        />
      }
    >
      <Steps count={3} at={1} />
      <Text style={styles.note}>{t('wet.delivery.beforeNote')}</Text>
      {before.map(({ tank, volume, nozzles, reading }) => (
        <Card key={tank.id} style={{ gap: 4 }}>
          <SectionHeading>{tank.name}</SectionHeading>
          <Field
            label={t('wet.delivery.dipBefore')}
            keyboardType="number-pad"
            numeric
            maxLength={6}
            value={dips[tank.id] ?? ''}
            onChangeText={(value) => setDips({ ...dips, [tank.id]: value })}
          />
          <DipProblem text={dips[tank.id] ?? ''} volume={volume} unit={unitShort(tank.unit)} />
          <Choices
            label={t('wet.delivery.salesDuring')}
            options={[
              { value: 'read', title: t('wet.delivery.readMeters') },
              { value: 'nothing', title: t('wet.delivery.nothingSold') },
            ]}
            value={sold[tank.id] ?? 'read'}
            onChange={(value) => setSold({ ...sold, [tank.id]: value })}
          />
          {reading && nozzles.length === 0 ? (
            <Text style={styles.note}>{t('wet.delivery.noNozzles')}</Text>
          ) : null}
          {reading
            ? nozzles.map((nozzle) => (
                <Field
                  key={nozzle.id}
                  label={t('wet.delivery.meterBefore', { nozzle: nozzleName(nozzle) })}
                  keyboardType="decimal-pad"
                  value={meters[nozzle.id] ?? ''}
                  onChangeText={(value) => setMeters({ ...meters, [nozzle.id]: value })}
                />
              ))
            : null}
        </Card>
      ))}
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}

export function DipProblem({
  text,
  volume,
  unit,
}: {
  text: string;
  volume: ReturnType<typeof dipVolume> | null;
  unit: string;
}) {
  if (!text.trim()) return null;
  if (volume === null) return <ErrorText>{t('wet.dip.badMm')}</ErrorText>;
  if (!volume.ok)
    return (
      <ErrorText>
        {volume.reason === 'outside_chart'
          ? t('wet.dip.outside', { min: volume.minMm, max: volume.maxMm })
          : t('wet.noChart')}
      </ErrorText>
    );
  return (
    <FigureRow label={t('wet.dip.volume')} value={`${formatVolume(volume.volumeMilli)} ${unit}`} />
  );
}

/** Naira as typed, or null when left empty; undefined when it is not an amount. */
function naira(text: string): bigint | null | undefined {
  if (!text.trim()) return null;
  return parseNaira(text.trim()) ?? undefined;
}

function AfterForm({
  snapshot,
  draft,
  onConfirm,
  onCancel,
  onBack,
}: {
  snapshot: WetStockSnapshot;
  draft: DeliveryDraft;
  onConfirm: (delivery: Omit<NewDelivery, 'tanks'>, after: AfterTank[]) => Promise<void>;
  onCancel: () => Promise<void>;
  onBack: () => void;
}) {
  const [dips, setDips] = useState<Record<string, string>>({});
  const [meters, setMeters] = useState<Record<string, string>>({});
  const [claimNote, setClaimNote] = useState('');
  const [costs, setCosts] = useState({ product: '', freight: '', other: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tankOf = (id: string) => snapshot.tanks.find((tank) => tank.id === id);
  const unit = unitShort(tankOf(draft.tanks[0]?.tankId ?? '')?.unit ?? 'litre');
  const nozzleOf = (id: string) => snapshot.nozzles.find((nozzle) => nozzle.id === id);

  const after = draft.tanks.map((entry: DraftTank) => {
    const tank = tankOf(entry.tankId);
    const mm = parseMm(dips[entry.tankId] ?? '');
    const volume = tank && mm !== null ? dipVolume(tank.chart, mm) : null;
    const readings = entry.meters.map((meter) => ({
      nozzleId: meter.nozzleId,
      before: meter.before,
      after: (meters[meter.nozzleId] ?? '').trim(),
    }));
    const sold = readings.every((reading) => isMeter(reading.after))
      ? soldDuringMilli(readings)
      : null;
    return { entry, tank, mm, volume, readings, sold };
  });
  const allRead = after.every(
    (each) => each.tank && each.volume?.ok === true && each.sold !== null,
  );
  const meterDown = after.some(
    (each) => each.readings.every((reading) => isMeter(reading.after)) && each.sold === null,
  );
  const check: DeliveryCheck | null = allRead
    ? deliveryCheck({
        waybillMilli: BigInt(draft.waybillMilli),
        tanks: after.map((each) => ({
          capacityMilli: each.tank!.capacityMilli,
          beforeMilli: BigInt(each.entry.beforeMilli),
          afterMilli: each.volume?.ok ? each.volume.volumeMilli : 0n,
          soldDuringMilli: each.sold ?? 0n,
        })),
      })
    : null;
  const product = naira(costs.product);
  const freight = naira(costs.freight);
  const other = naira(costs.other);
  const costsRight =
    product !== undefined &&
    freight !== undefined &&
    other !== undefined &&
    (product !== null || (freight === null && other === null));
  const needsNote = check?.claimNeeded === true;
  const ready =
    check !== null &&
    !check.overUllage &&
    check.receivedMilli > 0n &&
    (!needsNote || claimNote.trim().length > 0) &&
    costsRight;

  const confirm = async () => {
    if (!ready || !check) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(
        {
          draft,
          claimNote: needsNote ? claimNote.trim() : null,
          productCostPerUnitKobo: product ?? null,
          freightKobo: freight ?? null,
          otherCostsKobo: other ?? null,
          receivedMilli: check.receivedMilli,
          shortMilli: check.shortMilli,
        },
        after.map((each) => ({
          tankId: each.entry.tankId,
          dipMm: each.mm!,
          volumeMilli: each.volume?.ok ? each.volume.volumeMilli : 0n,
          meters: each.readings,
        })),
      );
      showMessage(t('wet.delivery.saved', { quantity: formatVolume(check.receivedMilli), unit }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  return (
    <Screen
      title={t('wet.delivery.receive')}
      subtitle={t('wet.delivery.afterStep')}
      scroll
      onBack={onBack}
      backDisabled={busy}
      footer={
        <Button
          title={t('wet.delivery.confirm')}
          busy={busy}
          disabled={!ready}
          onPress={() => void confirm()}
        />
      }
    >
      <Steps count={3} at={2} />
      <Notice tone="ok">
        <Text style={styles.body}>
          {t('wet.delivery.started', {
            waybill: draft.waybillNo,
            time: formatLagosTime(new Date(draft.startedAt)),
            quantity: formatVolume(BigInt(draft.waybillMilli)),
            unit,
          })}
        </Text>
      </Notice>
      {after.map(({ entry, tank, volume }, index) => (
        <Card key={entry.tankId} style={{ gap: 4 }}>
          <SectionHeading>{tank?.name ?? ''}</SectionHeading>
          <FigureRow
            label={t('wet.delivery.before')}
            value={`${entry.beforeMm} mm · ${formatVolume(BigInt(entry.beforeMilli))} ${unit}`}
          />
          <Field
            label={t('wet.delivery.dipAfter')}
            keyboardType="number-pad"
            numeric
            maxLength={6}
            value={dips[entry.tankId] ?? ''}
            onChangeText={(value) => setDips({ ...dips, [entry.tankId]: value })}
          />
          <DipProblem text={dips[entry.tankId] ?? ''} volume={volume} unit={unit} />
          {entry.nothingSold ? (
            <Text style={styles.note}>{t('wet.delivery.nothingSoldNote')}</Text>
          ) : null}
          {entry.meters.map((meter) => {
            const nozzle = nozzleOf(meter.nozzleId);
            return (
              <Field
                key={meter.nozzleId}
                label={t('wet.delivery.meterAfter', {
                  nozzle: nozzle ? nozzleName(nozzle) : '',
                  before: meter.before,
                })}
                keyboardType="decimal-pad"
                value={meters[meter.nozzleId] ?? ''}
                onChangeText={(value) => setMeters({ ...meters, [meter.nozzleId]: value })}
              />
            );
          })}
          {check ? (
            <>
              <FigureRow
                label={t('wet.delivery.received')}
                value={`${formatVolume(check.tanks[index]!.receivedMilli)} ${unit}`}
              />
              {check.tanks[index]!.overUllage ? (
                <ErrorText>
                  {t('wet.delivery.overUllage', {
                    quantity: formatVolume(check.tanks[index]!.ullageMilli),
                    unit,
                  })}
                </ErrorText>
              ) : null}
            </>
          ) : null}
        </Card>
      ))}
      {meterDown ? <ErrorText>{t('wet.delivery.meterDown')}</ErrorText> : null}
      {check ? (
        <Card tone={needsNote ? 'needs' : 'plain'} style={{ gap: 4 }}>
          <FigureRow
            label={t('wet.delivery.waybill')}
            value={`${formatVolume(BigInt(draft.waybillMilli))} ${unit}`}
          />
          <FigureRow
            strong
            label={t('wet.delivery.received')}
            value={`${formatVolume(check.receivedMilli)} ${unit}`}
          />
          <FigureRow
            label={check.shortMilli < 0n ? t('wet.delivery.over') : t('wet.delivery.short')}
            value={`${formatVolume(check.shortMilli < 0n ? -check.shortMilli : check.shortMilli)} ${unit}`}
          />
          <Text style={styles.note}>{t('wet.delivery.preview')}</Text>
        </Card>
      ) : null}
      {needsNote ? (
        <Field
          label={t('wet.delivery.claimNote')}
          value={claimNote}
          onChangeText={setClaimNote}
          maxLength={500}
          multiline
        />
      ) : null}
      <SectionHeading>{t('wet.delivery.costs')}</SectionHeading>
      <Text style={styles.note}>{t('wet.delivery.costsNote')}</Text>
      <Field
        label={t('wet.delivery.productCost', { unit })}
        keyboardType="decimal-pad"
        value={costs.product}
        onChangeText={(value) => setCosts({ ...costs, product: value })}
      />
      <Field
        label={t('wet.delivery.freight')}
        keyboardType="decimal-pad"
        value={costs.freight}
        onChangeText={(value) => setCosts({ ...costs, freight: value })}
      />
      <Field
        label={t('wet.delivery.otherCosts')}
        keyboardType="decimal-pad"
        value={costs.other}
        onChangeText={(value) => setCosts({ ...costs, other: value })}
      />
      {!costsRight ? <ErrorText>{t('wet.delivery.badCost')}</ErrorText> : null}
      <ErrorText>{error}</ErrorText>
      <View style={{ marginTop: 16 }}>
        <Button
          title={t('wet.delivery.cancel')}
          variant="secondary"
          disabled={busy}
          onPress={() => void onCancel().then(() => showMessage(t('wet.delivery.cancelled')))}
        />
      </View>
    </Screen>
  );
}
