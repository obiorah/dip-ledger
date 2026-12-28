import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { dipVolume, formatVolume } from '@dip-ledger/domain';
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
import { DipProblem } from './DeliveryScreen';
import { parseMm } from './DipsScreen';
import type { NewArrival, NewTransfer } from './transfer-saves';
import {
  withTargets,
  type TankState,
  type TransferState,
  type TransferTarget,
  type WetStockSnapshot,
} from './wet-stock-store';

/** Whether the other stations' tanks have been read from the server. */
type Away = 'loading' | 'loaded' | 'unavailable';

/** A station and tank as shown; another station's names are known only once read from the server. */
function placeOf(station: string, tank: string): string {
  const where = station || t('wet.transfer.otherStation');
  return tank ? t('wet.transfer.place', { station: where, tank }) : where;
}

/** WET-13: transfers on their way to this station that it has not recorded the arrival of. */
export function transfersToReceive(snapshot: WetStockSnapshot): TransferState[] {
  return snapshot.transfers.filter((transfer) => transfer.incoming && transfer.arrival === null);
}

/** A tank's dip as typed, with its litres from the chart. */
function dipOf(tank: TankState | undefined, text: string) {
  const mm = parseMm(text);
  const volume = tank && mm !== null ? dipVolume(tank.chart, mm) : null;
  return { mm, volume, milli: volume?.ok ? volume.volumeMilli : null };
}

/**
 * WET-13: fuel moved from one tank to another of the same product, here or at another station of the
 * business. The sending tank's dips before and after give the litres sent; the receiving station records
 * the arrival with its tank's dips, and the stock enters that tank then. The phone's figures are previews:
 * the server works them out again from its charts.
 */
export function TransferScreen({
  snapshot: local,
  loadTargets,
  onSend,
  onArrive,
  onBack,
}: {
  snapshot: WetStockSnapshot;
  /**
   * Reads the other stations' tanks from the server; missing while signed in offline. DEV-08 keeps them
   * off the device, so without the internet a transfer can go only to a tank of this station.
   */
  loadTargets?: () => Promise<TransferTarget[]>;
  onSend: (transfer: NewTransfer) => Promise<void>;
  onArrive: (arrival: NewArrival) => Promise<void>;
  onBack: () => void;
}) {
  const [targets, setTargets] = useState<TransferTarget[] | null>(null);
  const [away, setAway] = useState<Away>(loadTargets ? 'loading' : 'unavailable');
  useEffect(() => {
    if (!loadTargets) return;
    let current = true;
    loadTargets().then(
      (read) => {
        if (!current) return;
        setTargets(read);
        setAway('loaded');
      },
      () => {
        if (current) setAway('unavailable');
      },
    );
    return () => {
      current = false;
    };
    // Read once, when the screen opens: the parent passes a new function on every render.
  }, []);
  const snapshot = targets ? withTargets(local, targets) : local;
  const [view, setView] = useState<
    { kind: 'list' } | { kind: 'send' } | { kind: 'arrive'; id: string }
  >({ kind: 'list' });
  const unitOf = (productId: string) =>
    unitShort(snapshot.tanks.find((tank) => tank.productId === productId)?.unit ?? 'litre');

  if (view.kind === 'send')
    return (
      <SendForm
        snapshot={snapshot}
        away={away}
        onSend={async (transfer) => {
          await onSend(transfer);
          setView({ kind: 'list' });
        }}
        onBack={() => setView({ kind: 'list' })}
      />
    );
  const arriving =
    view.kind === 'arrive' ? snapshot.transfers.find((each) => each.id === view.id) : undefined;
  if (arriving)
    return (
      <ArrivalForm
        snapshot={snapshot}
        transfer={arriving}
        onArrive={async (arrival) => {
          await onArrive(arrival);
          setView({ kind: 'list' });
        }}
        onBack={() => setView({ kind: 'list' })}
      />
    );

  const waiting = transfersToReceive(snapshot);
  const others = snapshot.transfers.filter((transfer) => !waiting.includes(transfer));
  return (
    <Screen
      title={t('wet.transfer.title')}
      scroll
      onBack={onBack}
      footer={
        <Button
          title={t('wet.transfer.send')}
          disabled={snapshot.stationId === null}
          onPress={() => setView({ kind: 'send' })}
        />
      }
    >
      {snapshot.stationId === null ? <Notice>{t('wet.noLocal')}</Notice> : null}
      {waiting.length > 0 ? <SectionHeading>{t('wet.transfer.waiting')}</SectionHeading> : null}
      {waiting.map((transfer) => (
        <Card key={transfer.id} tone="needs" style={{ gap: 4 }}>
          <TransferLines transfer={transfer} unit={unitOf(transfer.productId)} />
          <Button
            title={t('wet.transfer.receive')}
            variant="secondary"
            slim
            onPress={() => setView({ kind: 'arrive', id: transfer.id })}
          />
        </Card>
      ))}
      <SectionHeading>{t('wet.transfer.recent')}</SectionHeading>
      {others.length === 0 ? <Text style={styles.note}>{t('wet.transfer.none')}</Text> : null}
      {others.map((transfer) => (
        <Card key={transfer.id} style={{ gap: 4 }}>
          <TransferLines transfer={transfer} unit={unitOf(transfer.productId)} />
        </Card>
      ))}
    </Screen>
  );
}

function TransferLines({ transfer, unit }: { transfer: TransferState; unit: string }) {
  const { arrival, sentMilli } = transfer;
  const difference =
    arrival?.receivedMilli != null && sentMilli !== null ? sentMilli - arrival.receivedMilli : null;
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={[styles.body, { flex: 1 }]}>
          {t('wet.transfer.route', {
            from: placeOf(transfer.fromStationName, transfer.fromTankName),
            to: placeOf(transfer.toStationName, transfer.toTankName),
          })}
        </Text>
        {transfer.pending || arrival?.pending ? (
          <Chip tone="wait">{t('wet.notSynced')}</Chip>
        ) : arrival === null ? (
          <Chip tone="open">{t('wet.transfer.onTheWay')}</Chip>
        ) : null}
      </View>
      <Text style={styles.note}>
        {t('wet.transfer.sentAt', { time: formatLagosTime(new Date(transfer.sentAt)) })}
      </Text>
      {transfer.truckNo ? (
        <Text style={styles.note}>
          {t('wet.transfer.truck', { truck: transfer.truckNo, driver: transfer.driverName ?? '' })}
        </Text>
      ) : null}
      {sentMilli !== null ? (
        <FigureRow label={t('wet.transfer.sent')} value={`${formatVolume(sentMilli)} ${unit}`} />
      ) : null}
      {arrival?.receivedMilli != null ? (
        <FigureRow
          label={t('wet.transfer.received')}
          value={`${formatVolume(arrival.receivedMilli)} ${unit}`}
        />
      ) : null}
      {difference !== null && difference !== 0n ? (
        <FigureRow
          label={difference > 0n ? t('wet.transfer.lost') : t('wet.transfer.more')}
          value={`${formatVolume(difference > 0n ? difference : -difference)} ${unit}`}
        />
      ) : null}
    </>
  );
}

/** A tank a transfer can go into: this station's other tanks, then the business's other stations'. */
interface Target {
  tankId: string;
  stationId: string;
  title: string;
  hint: string;
}

function targetsFor(snapshot: WetStockSnapshot, from: TankState | undefined): Target[] {
  if (!from || snapshot.stationId === null) return [];
  const here = snapshot.tanks
    .filter((tank) => !tank.archived && tank.id !== from.id && tank.productId === from.productId)
    .map((tank) => ({
      tankId: tank.id,
      stationId: snapshot.stationId!,
      title: tank.name,
      hint: t('wet.transfer.here'),
    }));
  const away = snapshot.targets
    .filter((target) => target.productId === from.productId)
    .map((target) => ({
      tankId: target.tankId,
      stationId: target.stationId,
      title: target.tankName,
      hint: target.stationName,
    }));
  return [...here, ...away];
}

function SendForm({
  snapshot,
  away,
  onSend,
  onBack,
}: {
  snapshot: WetStockSnapshot;
  away: Away;
  onSend: (transfer: NewTransfer) => Promise<void>;
  onBack: () => void;
}) {
  const sources = snapshot.tanks.filter((tank) => !tank.archived && tank.chart.length > 0);
  const [step, setStep] = useState<0 | 1>(0);
  const [fromId, setFromId] = useState<string | null>(sources.length === 1 ? sources[0]!.id : null);
  const [toId, setToId] = useState<string | null>(null);
  const [truckNo, setTruckNo] = useState('');
  const [driverName, setDriverName] = useState('');
  const [beforeText, setBeforeText] = useState('');
  const [afterText, setAfterText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const from = sources.find((tank) => tank.id === fromId);
  const targets = targetsFor(snapshot, from);
  const to = targets.find((target) => target.tankId === toId);
  const byRoad = to !== undefined && to.stationId !== snapshot.stationId;
  const unit = unitShort(from?.unit ?? 'litre');
  // TODO(PRD-GAP) default: a transfer to another station goes by road and needs the truck and driver.
  const tanksReady =
    from !== undefined &&
    to !== undefined &&
    (!byRoad || (truckNo.trim().length > 0 && driverName.trim().length > 0));

  const before = dipOf(from, beforeText);
  const after = dipOf(from, afterText);
  const sentMilli =
    before.milli !== null && after.milli !== null ? before.milli - after.milli : null;
  const dipsReady = sentMilli !== null && sentMilli > 0n;

  const send = async () => {
    if (!from || !to || !dipsReady || before.mm === null || after.mm === null) return;
    setBusy(true);
    setError(null);
    try {
      await onSend({
        fromTankId: from.id,
        toStationId: to.stationId,
        toTankId: to.tankId,
        productId: from.productId,
        truckNo: byRoad ? truckNo.trim() : null,
        driverName: byRoad ? driverName.trim() : null,
        before: { dipMm: before.mm, volumeMilli: before.milli! },
        after: { dipMm: after.mm, volumeMilli: after.milli! },
      });
      const figures = { quantity: formatVolume(sentMilli), unit, tank: from.name };
      showMessage(
        byRoad
          ? t('wet.transfer.savedOut', figures)
          : t('wet.transfer.savedOutHere', { ...figures, to: to.title }),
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
        key="tanks"
        title={t('wet.transfer.send')}
        subtitle={t('wet.transfer.tanksStep')}
        scroll
        onBack={onBack}
        footer={
          <Button
            title={t('wet.transfer.next')}
            disabled={!tanksReady}
            onPress={() => setStep(1)}
          />
        }
      >
        <Steps count={2} at={0} />
        {sources.length === 0 ? <Text style={styles.note}>{t('wet.noTanks')}</Text> : null}
        {sources.length > 0 ? (
          <Choices
            label={t('wet.transfer.from')}
            across={1}
            options={sources.map((tank) => ({
              value: tank.id,
              title: tank.name,
              hint: tank.productName,
            }))}
            value={fromId}
            onChange={(id) => {
              setFromId(id);
              setToId(null);
            }}
          />
        ) : null}
        {from && away === 'loading' ? (
          <Text style={styles.note}>{t('wet.transfer.lookingAway')}</Text>
        ) : null}
        {from && away === 'unavailable' ? (
          <Text style={styles.note}>{t('wet.transfer.awayOffline')}</Text>
        ) : null}
        {from && away !== 'loading' && targets.length === 0 ? (
          <Text style={styles.note}>
            {t('wet.transfer.noTargets', { product: from.productName })}
          </Text>
        ) : null}
        {targets.length > 0 ? (
          <Choices
            label={t('wet.transfer.to')}
            across={1}
            options={targets.map((target) => ({
              value: target.tankId,
              title: target.title,
              hint: target.hint,
            }))}
            value={toId}
            onChange={setToId}
          />
        ) : null}
        {byRoad ? (
          <>
            <Text style={styles.note}>{t('wet.transfer.byRoad')}</Text>
            <Field label={t('wet.transfer.truckNo')} value={truckNo} onChangeText={setTruckNo} />
            <Field
              label={t('wet.transfer.driver')}
              value={driverName}
              onChangeText={setDriverName}
            />
          </>
        ) : null}
      </Screen>
    );

  return (
    <Screen
      key="dips"
      title={t('wet.transfer.send')}
      subtitle={t('wet.transfer.dipsStep', { tank: from?.name ?? '' })}
      scroll
      onBack={() => setStep(0)}
      backDisabled={busy}
      footer={
        <Button
          title={t('wet.transfer.confirmSend')}
          busy={busy}
          disabled={!dipsReady}
          onPress={() => void send()}
        />
      }
    >
      <Steps count={2} at={1} />
      <Text style={styles.note}>{t('wet.transfer.dipNote')}</Text>
      <DipFields
        unit={unit}
        beforeText={beforeText}
        afterText={afterText}
        before={before.volume}
        after={after.volume}
        onBefore={setBeforeText}
        onAfter={setAfterText}
      />
      {sentMilli !== null && sentMilli <= 0n ? (
        <ErrorText>{t('wet.transfer.notLower')}</ErrorText>
      ) : null}
      {dipsReady ? (
        <Card style={{ gap: 4 }}>
          <FigureRow
            label={t('wet.transfer.sent')}
            value={`${formatVolume(sentMilli)} ${unit}`}
            strong
          />
          <Text style={styles.note}>{t('wet.transfer.preview')}</Text>
        </Card>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
    </Screen>
  );
}

function DipFields(props: {
  unit: string;
  beforeText: string;
  afterText: string;
  before: ReturnType<typeof dipVolume> | null;
  after: ReturnType<typeof dipVolume> | null;
  onBefore: (text: string) => void;
  onAfter: (text: string) => void;
}) {
  return (
    <>
      <Field
        label={t('wet.delivery.dipBefore')}
        keyboardType="number-pad"
        numeric
        maxLength={6}
        value={props.beforeText}
        onChangeText={props.onBefore}
      />
      <DipProblem text={props.beforeText} volume={props.before} unit={props.unit} />
      <Field
        label={t('wet.delivery.dipAfter')}
        keyboardType="number-pad"
        numeric
        maxLength={6}
        value={props.afterText}
        onChangeText={props.onAfter}
      />
      <DipProblem text={props.afterText} volume={props.after} unit={props.unit} />
    </>
  );
}

function ArrivalForm({
  snapshot,
  transfer,
  onArrive,
  onBack,
}: {
  snapshot: WetStockSnapshot;
  transfer: TransferState;
  onArrive: (arrival: NewArrival) => Promise<void>;
  onBack: () => void;
}) {
  const tank = snapshot.tanks.find((each) => each.id === transfer.toTankId);
  const [beforeText, setBeforeText] = useState('');
  const [afterText, setAfterText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unit = unitShort(tank?.unit ?? 'litre');
  const before = dipOf(tank, beforeText);
  const after = dipOf(tank, afterText);
  const receivedMilli =
    before.milli !== null && after.milli !== null ? after.milli - before.milli : null;
  // WET-05 for a transfer: no more than the room the tank had.
  const roomMilli = tank && before.milli !== null ? tank.capacityMilli - before.milli : null;
  const overRoom = receivedMilli !== null && roomMilli !== null && receivedMilli > roomMilli;
  const ready = tank !== undefined && receivedMilli !== null && receivedMilli > 0n && !overRoom;
  const difference =
    receivedMilli !== null && transfer.sentMilli !== null
      ? transfer.sentMilli - receivedMilli
      : null;

  const arrive = async () => {
    if (!tank || !ready || before.mm === null || after.mm === null) return;
    setBusy(true);
    setError(null);
    try {
      await onArrive({
        transferId: transfer.id,
        toTankId: tank.id,
        before: { dipMm: before.mm, volumeMilli: before.milli! },
        after: { dipMm: after.mm, volumeMilli: after.milli! },
      });
      showMessage(
        t('wet.transfer.savedIn', {
          quantity: formatVolume(receivedMilli),
          unit,
          tank: tank.name,
        }),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  return (
    <Screen
      title={t('wet.transfer.arrivalTitle', { tank: transfer.toTankName })}
      scroll
      onBack={onBack}
      backDisabled={busy}
      footer={
        <Button
          title={t('wet.transfer.confirmArrival')}
          busy={busy}
          disabled={!ready}
          onPress={() => void arrive()}
        />
      }
    >
      <Card style={{ gap: 4 }}>
        <TransferLines transfer={transfer} unit={unit} />
      </Card>
      {!tank ? (
        <Notice>{t('wet.transfer.noTank')}</Notice>
      ) : tank.chart.length === 0 ? (
        <Notice>{t('wet.noChart')}</Notice>
      ) : (
        <>
          <Text style={styles.note}>{t('wet.transfer.arrivalNote')}</Text>
          <DipFields
            unit={unit}
            beforeText={beforeText}
            afterText={afterText}
            before={before.volume}
            after={after.volume}
            onBefore={setBeforeText}
            onAfter={setAfterText}
          />
        </>
      )}
      {receivedMilli !== null && receivedMilli <= 0n ? (
        <ErrorText>{t('wet.transfer.notHigher')}</ErrorText>
      ) : null}
      {overRoom && roomMilli !== null ? (
        <ErrorText>
          {t('wet.delivery.overUllage', { quantity: formatVolume(roomMilli), unit })}
        </ErrorText>
      ) : null}
      {ready ? (
        <Card style={{ gap: 4 }}>
          <FigureRow
            label={t('wet.transfer.received')}
            value={`${formatVolume(receivedMilli)} ${unit}`}
            strong
          />
          {difference !== null && difference !== 0n ? (
            <FigureRow
              label={difference > 0n ? t('wet.transfer.lost') : t('wet.transfer.more')}
              value={`${formatVolume(difference > 0n ? difference : -difference)} ${unit}`}
            />
          ) : null}
          <Text style={styles.note}>{t('wet.transfer.preview')}</Text>
        </Card>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
    </Screen>
  );
}
