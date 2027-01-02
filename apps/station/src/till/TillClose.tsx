import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import {
  countedCashKobo,
  formatNaira,
  NOTES_NAIRA,
  parseNaira,
  tillVariance,
  type VarianceBand,
  type VarianceThresholds,
} from '@dip-ledger/domain';
import type { StaffSession } from '../api';
import { t } from '../i18n';
import type { SaveValues } from '../sync/local-sync';
import { formatLagosTime } from '../screens/NeedsAttentionScreen';
import {
  Button,
  Card,
  colors,
  Difference,
  ErrorText,
  Field,
  Line,
  Notice,
  Screen,
  SectionHeading,
  showMessage,
  styles as ui,
  Switch,
} from '../ui';
import { AmountField } from './fields';
import { tillPhase, type TillCount, type TillState } from './till-store';

// POS-11, BR-MRT-04: the till's close. The cashier counts the drawer; a difference within the till's own
// limit closes it at once, a larger one waits for a manager (or the owner) to accept it or send it back.

/**
 * TODO(PRD-GAP): the PRD names no permission to accept a till's difference; the shift ones are used,
 * tier 1 for a manager's band and tier 2 for the owner's, as on the server (TillCloseService).
 */
export const TILL_TIER1 = 'shift.variance.approve.tier1';
export const TILL_TIER2 = 'shift.variance.approve.tier2';

const naira = (kobo: bigint) => formatNaira(kobo);

const may = (session: StaffSession, permission: string) =>
  session.permissions?.includes(permission) ?? false;

type Save = (table: string, values: SaveValues) => Promise<string>;

const BAND_TEXT = {
  automatic: 'till.close.automatic',
  manager: 'till.close.manager',
  owner: 'till.close.owner',
} as const satisfies Record<VarianceBand, string>;

/** POS-11: the cash expected in a till, from what this device knows of it. */
export function expectedOf(
  till: TillState,
  declaredKobo: bigint,
  limits: VarianceThresholds,
  pettyCashKobo = 0n,
) {
  return tillVariance(
    declaredKobo,
    {
      cashSalesKobo: till.takings.cashKobo,
      cashRefundsKobo: till.takings.cashRefundsKobo,
      // EXP1-03: approved expenses paid from the till's cash.
      pettyCashKobo,
      openingFloatKobo: till.openingFloatKobo,
    },
    limits,
  );
}

/** The last count of a till, if any. */
export const lastCountOf = (till: TillState): TillCount | undefined =>
  till.counts[till.counts.length - 1];

/** POS-11: the cashier counts the drawer, by notes or as one total, then sees the difference. */
export function CloseTill({
  till,
  limits,
  parkedCount,
  save,
  device,
  session,
  onBack,
  pettyCashKobo = 0n,
  terminalNames = [],
}: {
  till: TillState;
  session: StaffSession;
  /** PRD-GAPS No. 112: the card terminals named here before. */
  terminalNames?: readonly string[];
  limits: VarianceThresholds;
  /** TODO(PRD-GAP): parked sales block the close; the PRD does not say what becomes of them. */
  parkedCount: number;
  save: Save;
  device: RegisteredDevice;
  onBack: (() => void) | undefined;
  /** EXP1-03: the approved expenses paid from this mart till's cash (a forecourt till's are its shift's). */
  pettyCashKobo?: bigint;
}) {
  const [byNotes, setByNotes] = useState(false);
  const [cash, setCash] = useState('');
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});
  const [coins, setCoins] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = lastCountOf(till);
  const recount = last?.decision === 'recount';
  const [cards, setCards] = useState<TerminalRow[]>(() =>
    till.terminals?.length
      ? till.terminals.map(({ label, totalKobo }) => ({ label, total: formatNaira(totalKobo) }))
      : [NO_TERMINAL],
  );
  // Without card sales nothing is asked; a terminal that took money all the same can still be entered.
  const [haveSlips, setHaveSlips] = useState(
    till.takings.cardKobo !== 0n || Boolean(till.terminals?.length),
  );
  const terminals = haveSlips ? readTerminals(cards) : { totals: null };

  // As the shift close (CloseShiftScreen): an empty note box is none; a total must be typed.
  const coinsKobo = coins.trim() ? parseNaira(coins) : 0n;
  const notesReadable = Object.values(notes).every((text) => /^\d{0,6}$/.test(text));
  const noteCounts = Object.fromEntries(
    NOTES_NAIRA.map((note) => [note, Number(notes[note] || 0)] as const).filter(([, n]) => n > 0),
  );
  const anyNotes = coins.trim() !== '' || Object.values(notes).some((text) => text !== '');
  const counted =
    notesReadable && coinsKobo !== null && coinsKobo >= 0n
      ? countedCashKobo(noteCounts, coinsKobo)
      : null;
  const typed = parseNaira(cash);
  const declared = byNotes
    ? anyNotes
      ? counted
      : null
    : typed !== null && typed >= 0n
      ? typed
      : null;
  const result = declared === null ? null : expectedOf(till, declared, limits, pettyCashKobo);

  const close = async () => {
    if (declared === null || !result || 'problem' in terminals) return;
    setBusy(true);
    setError(null);
    try {
      await save('till_closings', (at) => ({
        till_session_id: till.id,
        attempt: (last?.attempt ?? 0) + 1,
        declared_cash_kobo: declared.toString(),
        cash_count: byNotes
          ? JSON.stringify({
              notes: Object.fromEntries(
                Object.entries(noteCounts).map(([note, n]) => [String(note), n]),
              ),
              coins_kobo: (coinsKobo ?? 0n).toString(),
            })
          : null,
        // Null: not entered, which the report says; never 0.
        terminals: terminals.totals && JSON.stringify(terminals.totals),
        // Shown until the server's copy comes; it works these out itself.
        station_id: device.stationId,
        expected_cash_kobo: result.expectedKobo.toString(),
        variance_kobo: result.varianceKobo.toString(),
        band: result.band,
        closed_at: at.toISOString(),
        created_by: session.userId,
      }));
      showMessage(
        result.band === 'automatic'
          ? t('till.close.closed', { amount: naira(declared) })
          : t('till.close.sent'),
      );
    } catch {
      setError(t('common.notSaved'));
    } finally {
      setBusy(false);
    }
  };

  if (checked && result && declared !== null)
    return (
      <Screen
        scroll
        title={t('till.close.title')}
        onBack={() => setChecked(false)}
        backDisabled={busy}
        footer={
          <Button
            title={t('till.close.confirm')}
            busy={busy}
            disabled={'problem' in terminals}
            onPress={() => void close()}
          />
        }
      >
        <Card>
          <Line label={t('till.close.float')} value={`₦${naira(till.openingFloatKobo)}`} />
          <Line label={t('till.close.cashSales')} value={`₦${naira(till.takings.cashKobo)}`} />
          <Line
            label={t('till.close.cashRefunds')}
            value={`−₦${naira(till.takings.cashRefundsKobo)}`}
          />
          {pettyCashKobo !== 0n ? (
            <Line label={t('cash.expenses')} value={`−₦${naira(pettyCashKobo)}`} />
          ) : null}
          <Line label={t('cash.expected')} value={`₦${naira(result.expectedKobo)}`} sum />
          <Line label={t('cash.declared')} value={`₦${naira(declared)}`} />
          <Difference varianceKobo={result.varianceKobo} large />
        </Card>
        <Card>
          <Line label={t('cash.card')} value={`₦${naira(till.takings.cardKobo)}`} />
          <Line label={t('cash.transfer')} value={`₦${naira(till.takings.transferKobo)}`} />
        </Card>
        <TillTerminals
          rows={cards}
          onRows={setCards}
          have={haveSlips}
          onHave={setHaveSlips}
          names={terminalNames}
          problem={'problem' in terminals ? terminals.problem : null}
        />
        <Notice tone={result.band === 'automatic' ? 'ok' : 'warn'}>
          <Text style={ui.body}>{t(BAND_TEXT[result.band])}</Text>
        </Notice>
        <Button
          title={t('till.close.again')}
          variant="text"
          disabled={busy}
          onPress={() => setChecked(false)}
        />
        <ErrorText>{error}</ErrorText>
      </Screen>
    );

  const blocked = parkedCount > 0;
  return (
    <Screen
      scroll
      title={recount ? t('till.close.recount') : t('till.close.title')}
      subtitle={t('till.close.subtitle')}
      onBack={onBack}
      footer={
        <Button
          title={t('till.close.check')}
          disabled={blocked || declared === null || !notesReadable}
          onPress={() => setChecked(true)}
        />
      }
    >
      {recount && last ? (
        <Notice tone="warn">
          <Text style={ui.body}>
            {t('till.close.sentBack', {
              name: last.decidedByName ?? t('till.decide.aManager'),
              comment: last.comment ?? '',
            })}
          </Text>
        </Notice>
      ) : null}
      {blocked ? (
        <Notice tone="warn">
          <Text style={ui.body}>{t('till.close.parked', { count: parkedCount })}</Text>
        </Notice>
      ) : null}
      <Switch
        label={t('close.countBy')}
        options={[
          { value: 'total', title: t('close.oneTotal') },
          { value: 'notes', title: t('close.notes') },
        ]}
        value={byNotes ? 'notes' : 'total'}
        onChange={(value) => setByNotes(value === 'notes')}
      />
      {byNotes ? (
        <View>
          {NOTES_NAIRA.map((note) => {
            const text = notes[note] ?? '';
            const name = naira(BigInt(note) * 100n).replace('.00', '');
            return (
              <View key={note} style={local.noteRow}>
                <Text style={[ui.label, ui.labelFigures, local.noteName]}>₦{name}</Text>
                <View style={local.noteField}>
                  <Field
                    label={t('close.note', { note: name })}
                    labelShown={false}
                    keyboardType="number-pad"
                    numeric
                    placeholder="0"
                    maxLength={6}
                    value={text}
                    onChangeText={(next) =>
                      setNotes((current) => ({ ...current, [note]: next.trim() }))
                    }
                  />
                </View>
                <Text style={[ui.figure, local.noteSum]}>
                  {/^\d{1,6}$/.test(text) && Number(text) > 0
                    ? `₦${naira(BigInt(note) * 100n * BigInt(text))}`
                    : ''}
                </Text>
              </View>
            );
          })}
          <AmountField label={t('close.coins')} value={coins} onChangeText={setCoins} />
          {notesReadable ? null : <ErrorText>{t('close.badNotes')}</ErrorText>}
          {counted === null ? null : (
            <Line sum label={t('close.counted')} value={`₦${naira(counted)}`} />
          )}
        </View>
      ) : (
        <AmountField
          label={t('till.close.cash')}
          value={cash}
          onChangeText={(next) => {
            setCash(next);
            setError(null);
          }}
        />
      )}
      {!byNotes && cash.trim() && declared === null ? (
        <ErrorText>{t('till.close.badCash')}</ErrorText>
      ) : null}
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}

interface TerminalRow {
  label: string;
  total: string;
}
const NO_TERMINAL: TerminalRow = { label: '', total: '' };

/** The rows as the upload takes them, or what is still missing. */
function readTerminals(
  rows: readonly TerminalRow[],
): { totals: { label: string; total_kobo: string }[] } | { problem: string } {
  const totals: { label: string; total_kobo: string }[] = [];
  for (const row of rows) {
    const label = row.label.trim();
    const kobo = parseNaira(row.total);
    if (!label || kobo === null || kobo < 0n) return { problem: t('till.card.needed') };
    if (totals.some((each) => each.label.toLowerCase() === label.toLowerCase()))
      return { problem: t('till.card.twice', { label }) };
    totals.push({ label, total_kobo: kobo.toString() });
  }
  return { totals };
}

/**
 * PRD-GAPS No. 112 (ADR 0038): the end-of-day total of each card terminal the till used. A cashier without a slip says
 * so, and the till still closes: the report then reads "not entered".
 */
function TillTerminals({
  rows,
  onRows,
  have,
  onHave,
  names,
  problem,
}: {
  rows: readonly TerminalRow[];
  onRows: (rows: TerminalRow[]) => void;
  have: boolean;
  onHave: (have: boolean) => void;
  names: readonly string[];
  problem: string | null;
}) {
  const change = (index: number, next: Partial<TerminalRow>) =>
    onRows(rows.map((row, i) => (i === index ? { ...row, ...next } : row)));
  const given = new Set(rows.map(({ label }) => label.trim().toLowerCase()));
  const free = names.filter((name) => !given.has(name.toLowerCase()));
  return (
    <Card style={{ gap: 8 }}>
      <SectionHeading>{t('till.card.title')}</SectionHeading>
      <Text style={ui.note}>{t('till.card.how')}</Text>
      <Switch
        label={t('till.card.choice')}
        options={[
          { value: 'have', title: t('till.card.have') },
          { value: 'none', title: t('till.card.none') },
        ]}
        value={have ? 'have' : 'none'}
        onChange={(value) => onHave(value === 'have')}
      />
      {have ? (
        <>
          {rows.map((row, index) => {
            const n = index + 1;
            return (
              <View key={index} style={{ gap: 8 }}>
                <Field
                  label={t('till.card.terminal', { n })}
                  maxLength={40}
                  value={row.label}
                  onChangeText={(label) => change(index, { label })}
                />
                {row.label.trim() === ''
                  ? free
                      .slice(0, 4)
                      .map((name) => (
                        <Button
                          key={name}
                          title={name}
                          variant="text"
                          onPress={() => change(index, { label: name })}
                        />
                      ))
                  : null}
                <AmountField
                  label={t('till.card.total', { n })}
                  value={row.total}
                  onChangeText={(total) => change(index, { total })}
                />
                {rows.length > 1 ? (
                  <Button
                    title={t('till.card.remove', { n })}
                    variant="text"
                    onPress={() => onRows(rows.filter((_, i) => i !== index))}
                  />
                ) : null}
              </View>
            );
          })}
          <Button
            title={t('till.card.add')}
            variant="secondary"
            onPress={() => onRows([...rows, NO_TERMINAL])}
          />
          {problem ? <Text style={ui.note}>{problem}</Text> : null}
        </>
      ) : (
        <Text style={ui.note}>{t('till.card.noneHow')}</Text>
      )}
    </Card>
  );
}

/** POS-11: the cashier's till waits for a manager to accept its difference. */
export function TillWaiting({
  till,
  onBack,
  decideButton,
}: {
  till: TillState;
  onBack: () => void;
  decideButton: ReactNode;
}) {
  const last = lastCountOf(till);
  return (
    <Screen scroll title={t('till.waiting.title')} subtitle={t('till.waiting.how')} onBack={onBack}>
      {last ? (
        <Card>
          <Line label={t('cash.expected')} value={`₦${naira(last.expectedKobo)}`} />
          <Line label={t('cash.declared')} value={`₦${naira(last.declaredKobo)}`} />
          <Difference varianceKobo={last.varianceKobo} large />
          <Text style={ui.note}>{t(BAND_TEXT[last.band])}</Text>
        </Card>
      ) : null}
      {decideButton}
    </Screen>
  );
}

/** POS-11: the station's tills whose difference waits, for whoever may decide. */
export const tillsWaiting = (tills: readonly TillState[]) =>
  tills.filter((till) => tillPhase(till) === 'waiting' && lastCountOf(till));

/**
 * POS-11, ROLE-03, BR-APR-04: why this person may not decide this count here, or null. The phone knows
 * permissions but not their scope; the server checks scope, and whether an owner is the only one.
 */
export function cannotDecide(
  session: StaffSession,
  till: TillState,
  count: TillCount,
): 'ownerOnly' | 'own' | null {
  const owner = may(session, TILL_TIER2);
  if (count.band === 'owner' && !owner) return 'ownerOnly';
  const own = till.cashierId === session.userId || count.createdBy === session.userId;
  // TODO(PRD-GAP) as BR-APR-04: an owner may decide their own till only when nobody else can.
  if (own && !owner) return 'own';
  return null;
}

export function DecideTills({
  tills,
  session,
  save,
  device,
  onBack,
}: {
  tills: readonly TillState[];
  session: StaffSession;
  save: Save;
  device: RegisteredDevice;
  onBack: () => void;
}) {
  const waiting = tillsWaiting(tills);
  return (
    <Screen scroll title={t('till.decide.title')} onBack={onBack}>
      {waiting.length === 0 ? <Text style={ui.note}>{t('till.decide.none')}</Text> : null}
      {waiting.map((till) => (
        <DecideOne key={till.id} till={till} session={session} save={save} device={device} />
      ))}
    </Screen>
  );
}

function DecideOne({
  till,
  session,
  save,
  device,
}: {
  till: TillState;
  session: StaffSession;
  save: Save;
  device: RegisteredDevice;
}) {
  const count = lastCountOf(till)!;
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const why = cannotDecide(session, till, count);
  const name = till.cashierName ?? t('till.decide.aCashier');

  const decide = async (decision: 'accept' | 'recount') => {
    if (!comment.trim()) return setError(t('till.decide.needComment'));
    setBusy(true);
    setError(null);
    try {
      await save('till_decisions', (at) => ({
        till_session_id: till.id,
        closing_id: count.id,
        decision,
        comment: comment.trim(),
        station_id: device.stationId,
        decided_by_name: session.name,
        decided_at: at.toISOString(),
      }));
      showMessage(
        decision === 'accept'
          ? t('till.decide.accepted', { name })
          : t('till.decide.sentBackDone', { name }),
      );
    } catch {
      setError(t('common.notSaved'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <Text style={ui.body}>
        {t('till.decide.till', { name, time: formatLagosTime(new Date(till.openedAt)) })}
      </Text>
      <Line label={t('cash.expected')} value={`₦${naira(count.expectedKobo)}`} />
      <Line label={t('cash.declared')} value={`₦${naira(count.declaredKobo)}`} />
      <Difference varianceKobo={count.varianceKobo} />
      {why ? (
        <Text style={ui.note}>{t(`till.decide.${why}`)}</Text>
      ) : (
        <>
          <Field
            label={t('till.decide.comment', { name })}
            maxLength={300}
            value={comment}
            onChangeText={(next) => {
              setComment(next);
              setError(null);
            }}
          />
          <View style={local.row}>
            <View style={local.grow}>
              <Button
                title={t('till.decide.recount')}
                variant="secondary"
                disabled={busy}
                onPress={() => void decide('recount')}
              />
            </View>
            <View style={local.grow}>
              <Button
                title={t('till.decide.accept')}
                busy={busy}
                onPress={() => void decide('accept')}
              />
            </View>
          </View>
          <ErrorText>{error}</ErrorText>
        </>
      )}
    </Card>
  );
}

const local = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8 },
  grow: { flex: 1 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 5 },
  noteName: { width: 84 },
  noteField: { flex: 1 },
  noteSum: { width: 112, color: colors.ink },
});
