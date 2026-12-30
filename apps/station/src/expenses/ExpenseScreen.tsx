import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  approvedAutomatically,
  correctedTime,
  formatNaira,
  parseNaira,
  settingInForce,
  tradingDayOf,
} from '@dip-ledger/domain';
import { addDays, shortDay } from '../calendar';
import {
  PhotoField,
  RECEIPT_PHOTO,
  usePhotoCamera,
  type PhotoCameraComponent,
} from '../photos/PhotoCamera';
import type { TakenPhoto } from '../photos/photo-store';
import { t } from '../i18n';
import { formatLagos, formatLagosTime } from '../screens/NeedsAttentionScreen';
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
import type { ExpenseSnapshot, ExpenseSource, ExpenseState } from './expense-store';

/** EXP1-01: a shift open at this station, to pay an expense from its cash. */
export interface OpenShift {
  id: string;
  attendantId: string;
  attendantName: string | null;
  /** Told apart by when it opened when two open shifts read the same (walk, 30 Dec). */
  openedAt?: Date | null;
}

/** What an expense writes on the device; the server decides whether it is approved (EXP1-02). */
export interface NewExpense {
  categoryId: string;
  amountKobo: bigint;
  payee: string;
  source: ExpenseSource;
  shiftId: string | null;
  tillSessionId: string | null;
  spentOn: string;
  note: string | null;
  /** The limit in force now, shown until the server's row comes down. */
  limitKobo: bigint;
  /** EXP1-06: an optional receipt photo, under 300 KB, queued after the expense is saved. */
  photo: TakenPhoto | null;
}

/** A source to pay from: a shift's or a till's cash, or the business's bank or card. */
interface SourceOption {
  key: string;
  source: ExpenseSource;
  shiftId: string | null;
  tillSessionId: string | null;
  title: string;
}

/**
 * EXP1-01 (CTO, 28 Dec 2026): an attendant or a cashier pays only from their own open shift or till. A
 * person who runs the station (`manages`) may use any open one, or the bank or a card. The server checks
 * again with the person's real scope.
 */
export function sourcesFor({
  userId,
  manages,
  shifts,
  tills,
}: {
  userId: string;
  manages: boolean;
  shifts: readonly OpenShift[];
  tills: ExpenseSnapshot['tills'];
}): SourceOption[] {
  const options: SourceOption[] = [];
  for (const shift of shifts)
    if (manages || shift.attendantId === userId)
      options.push({
        key: `shift:${shift.id}`,
        source: 'shift_cash',
        shiftId: shift.id,
        tillSessionId: null,
        title:
          shift.attendantId === userId
            ? t('expense.source.myShift')
            : t('expense.source.shift', { name: shift.attendantName ?? '–' }),
      });
  for (const till of tills)
    if (manages || till.cashierId === userId)
      options.push({
        key: `till:${till.id}`,
        source: 'till_cash',
        shiftId: null,
        tillSessionId: till.id,
        title:
          till.cashierId === userId
            ? t('expense.source.myTill')
            : t('expense.source.till', { name: till.cashierName ?? '–' }),
      });
  // Walk, 30 Dec: two open shifts or tills of one person read alike, so a repeated title also says when
  // its shift or till opened.
  const opened = new Map<string, Date | null>([
    ...shifts.map((shift) => [`shift:${shift.id}`, shift.openedAt ?? null] as const),
    ...tills.map((till) => [`till:${till.id}`, till.openedAt ?? null] as const),
  ]);
  const count = new Map<string, number>();
  for (const option of options) count.set(option.title, (count.get(option.title) ?? 0) + 1);
  for (const option of options) {
    const at = opened.get(option.key);
    if ((count.get(option.title) ?? 0) > 1 && at)
      option.title = t('expense.source.opened', { title: option.title, at: formatLagos(at) });
  }
  if (manages)
    for (const source of ['bank_transfer', 'card'] as const)
      options.push({
        key: source,
        source,
        shiftId: null,
        tillSessionId: null,
        title: t(`expense.source.${source}`),
      });
  return options;
}

const STATUS_TONE = {
  pending: 'wait',
  approved: 'open',
  rejected: 'closed',
  withdrawn: 'closed',
  reversed: 'closed',
} as const;

function ExpenseRow({ expense }: { expense: ExpenseState }) {
  return (
    <Card style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={[styles.cardTitle, { flex: 1 }]}>{expense.categoryName}</Text>
        {expense.pending ? <Chip tone="wait">{t('wet.notSynced')}</Chip> : null}
        <Chip tone={STATUS_TONE[expense.status]}>
          {expense.automatic && expense.status === 'approved'
            ? t('expense.status.automatic')
            : t(`expense.status.${expense.status}`)}
        </Chip>
      </View>
      <FigureRow label={expense.payee} value={`₦${formatNaira(expense.amountKobo)}`} />
      <Text style={styles.note}>
        {t(`expense.source.${expense.source}`)} · {shortDay(expense.spentOn)}
        {expense.madeAt ? ` · ${formatLagosTime(new Date(expense.madeAt))}` : ''}
      </Text>
    </Card>
  );
}

/**
 * EXP1-01 to EXP1-06: the station's latest expenses, and a form to record one. It is saved on the phone and
 * sent when online; whether it is approved at once is the server's call, by the limit in force when it was
 * made (EXP1-02), and the phone shows its preview.
 */
export function ExpenseScreen({
  snapshot,
  shifts,
  userId,
  manages,
  tradingDayStart,
  clockOffsetMs,
  now = Date.now,
  onSave,
  onBack,
  Camera: given,
}: {
  snapshot: ExpenseSnapshot;
  shifts: readonly OpenShift[];
  userId: string;
  /** The person runs the station: any open shift or till, or the bank or a card. */
  manages: boolean;
  tradingDayStart: string;
  clockOffsetMs: number | null;
  now?: () => number;
  onSave: (expense: NewExpense) => Promise<unknown>;
  onBack: () => void;
  /** EXP1-06: the camera for receipts, else PhotoCameraContext's; without one there are none. */
  Camera?: PhotoCameraComponent;
}) {
  const context = usePhotoCamera();
  const Camera = given ?? context;
  const [adding, setAdding] = useState(false);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [amountText, setAmountText] = useState('');
  const [payee, setPayee] = useState('');
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [daysBack, setDaysBack] = useState<'0' | '1'>('0');
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<TakenPhoto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const at = new Date(correctedTime(now(), clockOffsetMs));
  const today = tradingDayOf(at, tradingDayStart);
  const sources = sourcesFor({ userId, manages, shifts, tills: snapshot.tills });
  const source = sources.find((each) => each.key === sourceKey) ?? null;
  const amount = parseNaira(amountText);
  const amountRight = amount !== null && amount > 0n;
  const limit = settingInForce(snapshot.settings, at).autoApproveLimitKobo;
  const ready = categoryId !== null && amountRight && payee.trim() !== '' && source !== null;

  const reset = () => {
    setAdding(false);
    setCategoryId(null);
    setAmountText('');
    setPayee('');
    setSourceKey(null);
    setDaysBack('0');
    setNote('');
    setPhoto(null);
    setBusy(false);
  };

  const save = async () => {
    if (!ready || categoryId === null || amount === null || source === null) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        categoryId,
        amountKobo: amount,
        payee: payee.trim(),
        source: source.source,
        shiftId: source.shiftId,
        tillSessionId: source.tillSessionId,
        spentOn: addDays(today, -Number(daysBack)),
        note: note.trim() || null,
        limitKobo: limit,
        photo,
      });
      showMessage(
        approvedAutomatically(amount, limit) ? t('expense.saved') : t('expense.savedWaits'),
      );
      reset();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  if (!adding)
    return (
      <Screen
        title={t('expense.title')}
        subtitle={t('expense.subtitle')}
        scroll
        onBack={onBack}
        footer={
          snapshot.stationId === null ? undefined : (
            <Button title={t('expense.add')} onPress={() => setAdding(true)} />
          )
        }
      >
        {snapshot.stationId === null ? <Notice>{t('expense.noLocal')}</Notice> : null}
        {snapshot.stationId !== null && snapshot.expenses.length === 0 ? (
          <Text style={styles.note}>{t('expense.none')}</Text>
        ) : null}
        {snapshot.expenses.map((expense) => (
          <ExpenseRow key={expense.id} expense={expense} />
        ))}
      </Screen>
    );

  let problem: string | null = null;
  if (amountText.trim() && !amountRight) problem = t('expense.badAmount');
  return (
    <Screen
      title={t('expense.new')}
      scroll
      onBack={reset}
      backDisabled={busy}
      footer={
        <Button
          title={t('expense.save')}
          busy={busy}
          disabled={!ready}
          onPress={() => void save()}
        />
      }
    >
      <Choices
        label={t('expense.category')}
        across={2}
        options={snapshot.categories.map((category) => ({
          value: category.id,
          title: category.name,
        }))}
        value={categoryId}
        onChange={setCategoryId}
      />
      <Field
        label={t('expense.amount')}
        keyboardType="decimal-pad"
        numeric
        large
        maxLength={14}
        value={amountText}
        onChangeText={setAmountText}
      />
      {amountRight ? (
        <Text style={styles.note}>
          {approvedAutomatically(amount, limit)
            ? t('expense.previewAutomatic', { limit: `₦${formatNaira(limit)}` })
            : t('expense.previewWaits', { limit: `₦${formatNaira(limit)}` })}
        </Text>
      ) : null}
      <Field label={t('expense.payee')} maxLength={100} value={payee} onChangeText={setPayee} />
      <SectionHeading>{t('expense.source')}</SectionHeading>
      {sources.length === 0 ? (
        <Notice>{t('expense.noSource')}</Notice>
      ) : (
        <Choices
          label={t('expense.sourceLabel')}
          across={1}
          options={sources.map((each) => ({ value: each.key, title: each.title }))}
          value={sourceKey}
          onChange={setSourceKey}
        />
      )}
      <Choices
        label={t('expense.spentOn')}
        across={2}
        options={[
          { value: '0', title: t('expense.today', { day: shortDay(today) }) },
          { value: '1', title: t('expense.yesterday', { day: shortDay(addDays(today, -1)) }) },
        ]}
        value={daysBack}
        onChange={setDaysBack}
      />
      <Field label={t('expense.note')} maxLength={300} value={note} onChangeText={setNote} />
      <ErrorText>{problem ?? error}</ErrorText>
      {Camera ? (
        <PhotoField
          label={t('photo.receipt')}
          photo={photo}
          onChange={setPhoto}
          Camera={Camera}
          disabled={busy}
          size={RECEIPT_PHOTO}
        />
      ) : null}
    </Screen>
  );
}
