import type { ComponentProps, ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { formatNaira, formatVolume } from '@dip-ledger/domain';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession } from '../api';
import { BrandMark } from '../brand';
import { ReadOnlyNotice } from '../FromDipLedger';
import { FuelPriceBoard } from '../FuelPriceBoard';
import { t } from '../i18n';
import type { SyncSnapshot } from '../sync/local-sync';
import type { NeedItem } from '../sync/needs-you';
import type { SyncResult } from '../sync/sync-now';
import { takings, type NozzleState, type ShiftState } from '../sync/shifts';
import type { TodaySoFar } from '../sync/today';
import { SyncIndicator } from '../SyncIndicator';
import {
  Button,
  Card,
  Chip,
  Difference,
  IconButton,
  SectionHeading,
  colors,
  differenceOf,
  styles,
  useBarBelow,
} from '../ui';
import { body, figures } from '../type';
import { formatLagos } from './NeedsAttentionScreen';
import { nameOf, nozzlesOf, takingsText } from './shiftText';

type Icon = ComponentProps<typeof MaterialCommunityIcons>['name'];

/** The first word of a name, for the greeting. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/**
 * NFR-16 (station redesign, Home): who and where with the lock; the sync bar; what needs this person; then an
 * attendant's own shift, or a manager's day so far and open shifts; fuel prices; and More. Sell, Shifts,
 * Reports and Alerts are on the bottom bar.
 */
export function HomeScreen({
  device,
  session,
  sync,
  onLock,
  onSwitchUser,
  onNeedsAttention,
  onSyncNow,
  onPumps,
  onShift,
  onPumpTests,
  onSettings,
  onDips,
  dipsDue = 0,
  onDeliveries,
  deliveryBusy = false,
  onTransfers,
  transfersWaiting = 0,
  onReceive,
  ordersToReceive = 0,
  onCount,
  countsOpen = 0,
  onWriteOff,
  onOpenDrum,
  writeOffsWaiting = 0,
  onShopTransfer,
  shopTransfersArriving = 0,
  onExpenses,
  notice,
  noticeCount = notice ? 1 : 0,
  needs = [],
  onNeed,
  photos,
  photosWaiting,
  manages = false,
  today = null,
  announcement,
  planNotice,
  onOpenShift: openShift,
  onSell,
  onSales,
  onCloseShift,
  now,
}: {
  device: RegisteredDevice;
  session: StaffSession;
  sync: SyncSnapshot | null;
  onLock: () => void;
  onSwitchUser: () => void;
  onNeedsAttention: () => void;
  onSyncNow: () => Promise<SyncResult>;
  onPumps?: () => void;
  /** A card under Open shifts opens that shift. */
  onShift: (shift: ShiftState) => void;
  onPumpTests?: () => void;
  onSettings?: () => void;
  /** WET-01, WET-02: the tanks and their dips, for whoever may dip; missing otherwise. */
  onDips?: () => void;
  /** WET-02: active tanks still without today's opening dip. */
  dipsDue?: number;
  /** WET-03: receiving a delivery, for whoever may receive one; missing otherwise. */
  onDeliveries?: () => void;
  /** WET-03: a discharge has started on this device and waits for its dips after. */
  deliveryBusy?: boolean;
  /** WET-13: transfers between tanks, for whoever may receive a delivery; missing otherwise. */
  onTransfers?: () => void;
  /** WET-13: transfers on their way to this station whose arrival is not recorded yet. */
  transfersWaiting?: number;
  /** INV-03: receiving the shop's goods, for whoever may receive them; missing otherwise. */
  onReceive?: () => void;
  /** INV-03: this station's orders sent to suppliers and not yet all received. */
  ordersToReceive?: number;
  /** INV-05, INV-06: counting the shop's stock, for whoever may count; missing otherwise. */
  onCount?: () => void;
  /** INV-05: the counts open at this station. */
  countsOpen?: number;
  /** INV-07: writing off shop stock, for whoever may ask for write-offs; missing otherwise. */
  onWriteOff?: () => void;
  /** BR-MRT-03: only where an item is set up as a drum. */
  onOpenDrum?: () => void;
  /** INV-07: the station's write-offs waiting for approval or to be sent. */
  writeOffsWaiting?: number;
  /** INV-10: shop stock between stations, for whoever may transfer stock; missing otherwise. */
  onShopTransfer?: () => void;
  /** INV-10: shop stock on the way to this station, to record as arrived. */
  shopTransfersArriving?: number;
  /** EXP1-01: the station's expenses, for whoever may record one; missing otherwise. */
  onExpenses?: () => void;
  /** Meters due at a price change: first under Needs you, as they block a closing (BR-SHF-05). */
  notice?: ReactNode;
  /** How many things the notice holds: one card a shift whose meters are due. */
  noticeCount?: number;
  needs?: readonly NeedItem[];
  onNeed?: (item: NeedItem) => void;
  /** NFR-22: photos waiting to be sent, or not kept, under the sync line. */
  photos?: ReactNode;
  /** NFR-22: how many photos wait to be sent, so the sync line never says everything is uploaded. */
  photosWaiting?: number;
  /** Sees every shift here: the day so far and the open shifts instead of their own shift. */
  manages?: boolean;
  /** NFR-03: what this phone holds for the trading day, for whoever manages the station. */
  today?: TodaySoFar | null;
  /** ADM-08: one line from Dip Ledger, while no shift of this person is in progress. */
  announcement?: ReactNode;
  /** BIL-08: why no shift can be opened, where there were shifts before. */
  planNotice?: ReactNode;
  onOpenShift?: () => void;
  onSell?: () => void;
  onSales?: (shift: ShiftState) => void;
  onCloseShift?: (shift: ShiftState) => void;
  now?: () => number;
}) {
  const barBelow = useBarBelow();
  // BR-SUB-03: no new shift while the business is read-only; the notice says why.
  const onOpenShift = sync?.readOnly ? undefined : openShift;
  const allowed = (permission: string) => session.permissions?.includes(permission) ?? false;
  const count = needs.length + (notice ? noticeCount : 0);
  // Only one amber main button at a time: the meters due, or else the first thing that needs you.
  const mainFree = !notice;

  const more: { key: string; title: string; icon: Icon; onPress: () => void }[] = [];
  if (onPumps && allowed('pump.service.set'))
    more.push({ key: 'pumps', title: t('home.pumps'), icon: 'fuel', onPress: onPumps });
  if (onPumpTests && sync && allowed('pump.test.record'))
    more.push({
      key: 'tests',
      title: t('home.pumpTests'),
      icon: 'beaker-outline',
      onPress: onPumpTests,
    });
  if (onDips)
    more.push({
      key: 'dips',
      title: dipsDue > 0 ? t('wet.homeDue', { count: dipsDue }) : t('wet.home'),
      icon: 'gauge',
      onPress: onDips,
    });
  if (onDeliveries)
    more.push({
      key: 'deliveries',
      title: deliveryBusy ? t('wet.delivery.homeBusy') : t('wet.delivery.home'),
      icon: 'truck-outline',
      onPress: onDeliveries,
    });
  if (onTransfers)
    more.push({
      key: 'transfers',
      title:
        transfersWaiting > 0
          ? t('wet.transfer.homeWaiting', { count: transfersWaiting })
          : t('wet.transfer.home'),
      icon: 'tanker-truck',
      onPress: onTransfers,
    });
  if (onReceive)
    more.push({
      key: 'receive',
      title:
        ordersToReceive > 0
          ? t(ordersToReceive === 1 ? 'stock.receive.homeOneOrder' : 'stock.receive.homeOrders', {
              count: ordersToReceive,
            })
          : t('stock.receive.home'),
      icon: 'package-variant-closed',
      onPress: onReceive,
    });
  if (onCount)
    more.push({
      key: 'count',
      title:
        countsOpen > 0 ? t('stock.count.homeOpen', { count: countsOpen }) : t('stock.count.home'),
      icon: 'clipboard-list-outline',
      onPress: onCount,
    });
  if (onOpenDrum)
    more.push({
      key: 'open-drum',
      title: t('stock.drum.home'),
      icon: 'barrel',
      onPress: onOpenDrum,
    });
  if (onWriteOff)
    more.push({
      key: 'write-off',
      title:
        writeOffsWaiting > 0
          ? t('stock.writeOff.homeWaiting', { count: writeOffsWaiting })
          : t('stock.writeOff.home'),
      icon: 'package-variant-remove',
      onPress: onWriteOff,
    });
  if (onShopTransfer)
    more.push({
      key: 'shop-transfer',
      title:
        shopTransfersArriving > 0
          ? t('stock.transfer.homeWaiting', { count: shopTransfersArriving })
          : t('stock.transfer.home'),
      icon: 'swap-horizontal',
      onPress: onShopTransfer,
    });
  if (onExpenses)
    more.push({
      key: 'expenses',
      title: t('expense.home'),
      icon: 'receipt',
      onPress: onExpenses,
    });
  if (onSettings)
    more.push({
      key: 'settings',
      title: t('home.settings'),
      icon: 'cog-outline',
      onPress: onSettings,
    });
  more.push({
    key: 'switch',
    title: t('home.switchUser'),
    icon: 'swap-horizontal',
    onPress: onSwitchUser,
  });

  const shifts = sync?.shifts ?? [];
  const nozzles = sync?.nozzles ?? [];
  const mine = shifts.filter((shift) => shift.attendantId === session.userId);
  const ownOpen = mine.filter((shift) => shift.status === 'open');
  const lastWaiting = mine.find((shift) => shift.status === 'pending_approval');
  const openHere = shifts.filter((shift) => shift.status === 'open');
  // ROLE-05: also while a shift of theirs is open, so that they can close it.
  const showOwn = Boolean(sync) && !manages && (allowed('shift.open') || ownOpen.length > 0);

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={[styles.scrollContent, barBelow && styles.aboveBar]}
    >
      <View style={home.header}>
        <BrandMark size={40} />
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={styles.title}>
            {t('home.hello', { name: firstName(session.name) })}
          </Text>
          <Text style={styles.note}>
            {sync?.stationName ?? device.stationName} · {device.deviceName}
          </Text>
        </View>
        <IconButton label={t('home.lock')} onPress={onLock}>
          <MaterialCommunityIcons name="lock-outline" size={26} color={colors.ink} />
        </IconButton>
      </View>
      <View style={styles.body}>
        {sync ? (
          <SyncIndicator sync={sync} onSyncNow={onSyncNow} photosWaiting={photosWaiting} />
        ) : null}
        {photos}
        {sync?.readOnly ? <ReadOnlyNotice owner={allowed('subscription.manage')} /> : planNotice}
        {ownOpen.length === 0 ? announcement : null}

        {count > 0 ? (
          <View testID="needs-you" style={{ gap: 12 }}>
            <View style={home.row}>
              <SectionHeading>{t('home.needsYou')}</SectionHeading>
              <View
                accessible
                accessibilityLabel={t(count === 1 ? 'home.needsCountOne' : 'home.needsCountMany', {
                  count,
                })}
                style={home.count}
              >
                <Text style={home.countText}>{count}</Text>
              </View>
            </View>
            {notice}
            {needs.map((item, index) => (
              <Need
                key={needKey(item)}
                item={item}
                main={mainFree && index === 0}
                onPress={() => (item.kind === 'refused' ? onNeedsAttention() : onNeed?.(item))}
              />
            ))}
          </View>
        ) : sync ? (
          <View style={home.ok}>
            <MaterialCommunityIcons name="check" size={20} color={colors.balanced} />
            <Text style={home.okText}>{t('home.nothing')}</Text>
          </View>
        ) : null}

        {showOwn ? (
          <OwnShifts
            open={ownOpen}
            lastWaiting={lastWaiting}
            nozzles={nozzles}
            primary={mainFree && needs.length === 0}
            onOpenShift={onOpenShift}
            onSell={onSell}
            onSales={onSales}
            onCloseShift={onCloseShift}
          />
        ) : null}

        {sync && manages ? (
          <>
            {today ? <Today today={today} sync={sync} /> : null}
            <View style={home.row}>
              <SectionHeading>{t('home.openShifts')}</SectionHeading>
              {allowed('shift.open') && onOpenShift ? (
                <Button
                  title={`+ ${t('shifts.open')}`}
                  label={t('shifts.open')}
                  variant="secondary"
                  slim
                  onPress={onOpenShift}
                />
              ) : null}
            </View>
            {openHere.length === 0 ? (
              <Text style={styles.note}>{t('shifts.noneHere')}</Text>
            ) : (
              openHere.map((shift) => (
                <Pressable
                  key={shift.id}
                  testID={`open-shift-${shift.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={nameOf(shift.attendantName)}
                  onPress={() => onShift(shift)}
                  style={({ pressed }) => [styles.card, home.openCard, pressed && styles.pressed]}
                >
                  <View>
                    <View style={home.row}>
                      <Text style={home.cardTitle}>{nameOf(shift.attendantName)}</Text>
                      <Chip tone="open">{t('shifts.chipOpen')}</Chip>
                    </View>
                    <Text style={styles.note}>
                      {t('home.toNow', {
                        nozzles: nozzlesOf(shift, nozzles),
                        time: formatLagos(shift.openedAt.toISOString()),
                      })}
                    </Text>
                  </View>
                  <View style={home.row}>
                    <Text style={shift.mode === 'per_transaction' ? home.money : home.sentence}>
                      {takingsText(shift)}
                    </Text>
                    <Difference varianceKobo={null} />
                  </View>
                </Pressable>
              ))
            )}
          </>
        ) : null}

        {sync ? (
          <FuelPriceBoard
            fuel={sync.fuel}
            stationId={device.stationId}
            clockOffsetMs={sync.clockOffsetMs}
            now={now}
          />
        ) : null}

        <SectionHeading>{t('home.more')}</SectionHeading>
        <View style={home.grid}>
          {more.map((tile) => (
            <Pressable
              key={tile.key}
              testID={`tile-${tile.key}`}
              accessibilityRole="button"
              accessibilityLabel={tile.title}
              onPress={tile.onPress}
              style={({ pressed }) => [styles.card, home.tile, pressed && styles.pressed]}
            >
              <MaterialCommunityIcons name={tile.icon} size={28} color={colors.ink} />
              <Text style={home.tileTitle}>{tile.title}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </ScrollView>
  );
}

function needKey(item: NeedItem): string {
  switch (item.kind) {
    case 'recount':
    case 'decide':
      return `${item.kind}-${item.shift.id}`;
    case 'refused':
      return 'refused';
    case 'meter':
      return `meter-${item.alert.id}`;
    case 'card':
      return `card-${item.shiftId ?? 'day'}`;
    case 'tillCard':
      return `till-card-${item.tillId}`;
  }
}

/** What a need says: its title, the line under it, its button's words and its icon. */
function needText(item: NeedItem): { title: string; note: string; action: string; icon: Icon } {
  switch (item.kind) {
    case 'recount': {
      const last = item.shift.counts.at(-1);
      return {
        title: t('home.recount', { name: nameOf(item.shift.attendantName) }),
        note: t('variance.rejected', { comment: last?.decision?.comment ?? '' }),
        action: t('variance.recount'),
        icon: 'cash-refund',
      };
    }
    case 'decide': {
      const last = item.shift.counts.at(-1);
      return {
        title: t('home.decide', { name: nameOf(item.shift.attendantName) }),
        note: t('home.closedAt', {
          difference: differenceOf(last?.varianceKobo ?? null).words,
          time: last ? formatLagos(last.declaredAt.toISOString()) : '',
        }),
        action: t('home.review'),
        icon: 'cash',
      };
    }
    case 'refused':
      return {
        title: t('attention.title'),
        note: t(item.count === 1 ? 'attention.countOne' : 'attention.countMany', {
          count: item.count,
        }),
        action: t('home.needsAttention', { count: item.count }),
        icon: 'alert-circle-outline',
      };
    case 'meter':
      return {
        title: item.alert.title,
        note: item.alert.detail || item.alert.body,
        action: t('home.meterAlert'),
        icon: 'gauge',
      };
    case 'card':
    case 'tillCard': {
      const amount = formatNaira(
        item.differenceKobo < 0n ? -item.differenceKobo : item.differenceKobo,
      );
      return {
        title: t(item.differenceKobo < 0n ? 'card.under' : 'card.over', { amount }),
        note:
          item.kind === 'tillCard'
            ? t('home.cardTill', { name: nameOf(item.name) })
            : item.shiftId
              ? t('home.cardShift', { name: nameOf(item.name) })
              : t('home.cardDay'),
        action: t('card.title'),
        icon: 'credit-card-outline',
      };
    }
  }
}

/** One thing that needs this person: the first has a full-width button, the rest are one-tap rows. */
function Need({ item, main, onPress }: { item: NeedItem; main: boolean; onPress: () => void }) {
  const { title, note, action, icon } = needText(item);
  // A refused change keeps the words of today's button, "Needs attention (2)".
  const label = item.kind === 'refused' ? action : title;
  if (main)
    return (
      <Card tone="needs">
        <View style={[home.row, { alignItems: 'flex-start' }]}>
          <MaterialCommunityIcons name={icon} size={26} color={colors.ink} />
          <View style={{ flex: 1 }}>
            <Text style={home.needTitle}>{title}</Text>
            <Text style={styles.note}>{note}</Text>
          </View>
        </View>
        <Button title={action} onPress={onPress} />
      </Card>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        styles.cardNeeds,
        home.needRow,
        pressed && styles.pressed,
      ]}
    >
      <MaterialCommunityIcons name={icon} size={26} color={colors.ink} />
      <View style={{ flex: 1 }}>
        <Text style={home.needTitle}>{title}</Text>
        <Text style={styles.note}>{note}</Text>
      </View>
      <MaterialCommunityIcons name="chevron-right" size={26} color={colors.ink} />
    </Pressable>
  );
}

/** An attendant's own open shifts, each with its card, or that they have none. */
function OwnShifts({
  open,
  lastWaiting,
  nozzles,
  primary,
  onOpenShift,
  onSell,
  onSales,
  onCloseShift,
}: {
  open: readonly ShiftState[];
  lastWaiting: ShiftState | undefined;
  nozzles: readonly NozzleState[];
  primary: boolean;
  onOpenShift?: () => void;
  onSell?: () => void;
  onSales?: (shift: ShiftState) => void;
  onCloseShift?: (shift: ShiftState) => void;
}) {
  if (open.length === 0) {
    const sentBack = lastWaiting?.counts.at(-1)?.decision;
    return (
      <View style={{ gap: 12 }}>
        {lastWaiting ? (
          <Text style={home.waiting}>
            {sentBack ? t('home.lastSentBack') : t('home.lastWaiting')}
          </Text>
        ) : null}
        <Card>
          <Text accessibilityRole="header" style={styles.sectionHeading}>
            {t('home.noShift')}
          </Text>
          {onOpenShift ? <Text style={styles.note}>{t('home.noShiftNote')}</Text> : null}
          {onOpenShift ? (
            <Button
              title={t('shifts.open')}
              variant={primary ? 'primary' : 'secondary'}
              onPress={onOpenShift}
            />
          ) : null}
        </Card>
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      <SectionHeading>{t('home.yourShift')}</SectionHeading>
      {open.map((shift) => {
        const sells = shift.mode === 'per_transaction';
        const { count, amountKobo } = takings(shift);
        return (
          <Card key={shift.id}>
            <View style={[home.row, { alignItems: 'flex-start' }]}>
              <View style={{ flex: 1 }}>
                <Text style={home.cardTitle}>{nozzlesOf(shift, nozzles)}</Text>
                <Text style={styles.note}>
                  {t('shifts.since', { time: formatLagos(shift.openedAt.toISOString()) })}
                </Text>
              </View>
              <Chip tone="open">{t('shifts.chipOpen')}</Chip>
            </View>
            <View>
              <Text style={styles.note}>
                {sells
                  ? count === 1
                    ? t('home.oneSaleCount')
                    : t('home.salesCount', { count })
                  : takingsText(shift)}
              </Text>
              {sells ? <Text style={home.big}>₦{formatNaira(amountKobo)}</Text> : null}
            </View>
            {sells && onSell ? (
              <Button
                title={t('home.recordSale')}
                variant={primary ? 'primary' : 'secondary'}
                onPress={onSell}
              />
            ) : null}
            <View style={home.pair}>
              {sells && onSales ? (
                <View style={{ flex: 1 }}>
                  <Button
                    title={t('home.seeSales')}
                    variant="secondary"
                    onPress={() => onSales(shift)}
                  />
                </View>
              ) : null}
              {onCloseShift ? (
                <View style={{ flex: 1 }}>
                  <Button
                    title={t('home.closeShift')}
                    variant="secondary"
                    onPress={() => onCloseShift(shift)}
                  />
                </View>
              ) : null}
            </View>
          </Card>
        );
      })}
    </View>
  );
}

/** NFR-03: the day so far on this phone, in four figures, with what they leave out. */
function Today({ today, sync }: { today: TodaySoFar; sync: SyncSnapshot }) {
  const counted = today.countedShifts;
  return (
    <View testID="today" style={{ gap: 12 }}>
      <SectionHeading>{t('home.today')}</SectionHeading>
      <View style={home.grid}>
        <Card
          style={home.figure}
          label={`${t('home.salesValue')} ₦${formatNaira(today.salesKobo)}`}
        >
          <Text style={styles.note}>{t('home.salesValue')}</Text>
          <Text style={home.figureText} numberOfLines={1} adjustsFontSizeToFit>
            ₦{formatNaira(today.salesKobo)}
          </Text>
        </Card>
        <Card
          style={home.figure}
          label={`${t('home.litres')} ${formatVolume(today.litresMilli)} L`}
        >
          <Text style={styles.note}>{t('home.litres')}</Text>
          <Text style={home.figureText} numberOfLines={1} adjustsFontSizeToFit>
            {formatVolume(today.litresMilli)} L
          </Text>
        </Card>
        <View style={[styles.card, home.figure]}>
          <Text style={styles.note}>{t('home.cashDifference')}</Text>
          {counted > 0 ? (
            <Difference varianceKobo={today.cashDifferenceKobo} />
          ) : (
            <Text style={home.figureNone}>{t('cash.notCounted')}</Text>
          )}
        </View>
        <Card style={home.figure} label={`${t('home.openShifts')} ${today.openShifts}`}>
          <Text style={styles.note}>{t('home.openShifts')}</Text>
          <Text style={home.figureText}>{today.openShifts}</Text>
        </Card>
      </View>
      {counted > 0 || today.waitingShifts > 0 ? (
        <Text style={styles.note}>
          {t(counted === 1 ? 'home.countedOne' : 'home.countedMany', {
            count: counted,
            waiting: today.waitingShifts,
          })}
        </Text>
      ) : null}
      {today.reportAtClose > 0 ? (
        <Text style={styles.note}>
          {today.reportAtClose === 1
            ? t('home.reportAtCloseOne')
            : t('home.reportAtCloseMany', { count: today.reportAtClose })}
        </Text>
      ) : null}
      {!sync.connected ? (
        <Text style={styles.note}>
          {sync.lastSyncedAt
            ? t('home.asOf', { at: formatLagos(sync.lastSyncedAt) })
            : t('home.notSynced')}
        </Text>
      ) : null}
    </View>
  );
}

const home = {
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  count: {
    minWidth: 24,
    height: 24,
    borderRadius: 12,
    paddingHorizontal: 7,
    backgroundColor: colors.amber,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countText: { ...body(600), fontSize: 14, lineHeight: 24, color: colors.ink },
  ok: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  okText: { ...body(500), fontSize: 15, color: colors.balanced },
  needRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64 },
  openCard: { gap: 12, minHeight: 64 },
  needTitle: { ...body(600), fontSize: 16, color: colors.ink },
  cardTitle: { ...body(600), fontSize: 17, color: colors.ink, flexShrink: 1 },
  waiting: { ...body(500), fontSize: 15, color: colors.amberText },
  money: { ...figures(500), fontSize: 16, color: colors.ink, flexShrink: 1 },
  sentence: { ...body(400), fontSize: 15, color: colors.slate, flexShrink: 1 },
  big: { ...figures(600), fontSize: 24, lineHeight: 31, color: colors.ink },
  pair: { flexDirection: 'row', gap: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  figure: { flexBasis: '45%', flexGrow: 1, gap: 4 },
  figureText: { ...figures(600), fontSize: 19, lineHeight: 25, color: colors.ink },
  figureNone: { ...body(600), fontSize: 16, color: colors.slate },
  tile: { flexBasis: '45%', flexGrow: 1, minHeight: 93, padding: 14, gap: 12 },
  tileTitle: { ...body(600), fontSize: 16, color: colors.ink },
} as const;
