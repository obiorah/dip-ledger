'use client';

// POS-02, POS-06, POS-11: the parts of the Mart page: the day's tills and a till's panel, the quick keys,
// and the till limits. Built from the web redesign's parts (ui.tsx), like Shifts.
import { useCallback, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { formatNaira } from '@dip-ledger/domain';
import type {
  PromotionInput,
  PromotionRow,
  QuickKeySet,
  TillCount,
  TillDetail,
  TillSettings,
  TillSummary,
} from '@dip-ledger/contracts';
import {
  QUICK_KEY_PAGES,
  QUICK_KEYS_PER_PAGE,
  draftOf,
  keyLabel,
  keysOf,
  naira,
  percentText,
  placeOf,
  promotionInputOf,
  promotionOffer,
  promotionStatus,
  tillLimitsText,
  tillSettingsOf,
  tillStatus,
  type DraftKey,
  type PromotionForm,
} from '../lib/mart';
import { formatLagos } from '../lib/time';
import {
  AfterExpensesLines,
  AtCloseNote,
  CashExpenseList,
  LESS_EXPENSES,
  differenceNow,
} from './cash-expenses';
import { api } from './api-client';
import { CardCheck, TerminalForm, terminalKobo, type TerminalEnter } from './shift-reports';
import {
  Card,
  Chip,
  DataTable,
  Difference,
  differenceOf,
  ErrorNote,
  Loading,
  LoadError,
  Panel,
  Switch,
  type Column,
} from './ui';
import { errorText, useData } from './useData';
import { useViewOnly } from './plan-access';

const BAND_TEXT: Record<string, string> = {
  automatic: 'Within the automatic limit',
  manager: 'A station manager decides',
  owner: 'An owner decides',
};

/** POS-12: a forecourt till is not counted on its own; its sales are in the shift's count. */
const FORECOURT_TILL = 'Forecourt, counted with the shift';

/** POS-11: the day's tills at one station. */
export function TillTable({
  tills,
  onOpen,
}: {
  tills: readonly TillSummary[];
  onOpen: (till: TillSummary) => void;
}) {
  const columns: Column<TillSummary>[] = [
    { label: 'Cashier', title: true, cell: (till) => till.cashierName ?? 'Unknown' },
    { label: 'Opened', cell: (till) => formatLagos(till.openedAt) },
    {
      label: 'Status',
      cell: (till) => {
        if (till.shiftId) return <Chip tone="closed">{FORECOURT_TILL}</Chip>;
        const status = tillStatus(till);
        return <Chip tone={status.tone}>{status.label}</Chip>;
      },
    },
    { label: 'Sales', figure: true, cell: (till) => till.sales },
    { label: 'Sold', figure: true, cell: (till) => naira(till.salesKobo) },
    {
      label: 'Difference',
      cell: (till) =>
        till.shiftId ? (
          <Link href={`/shifts?shift=${till.shiftId}`}>See the shift</Link>
        ) : (
          <Difference varianceKobo={till.count ? differenceNow(till.count) : null} />
        ),
    },
    {
      label: 'Open',
      action: true,
      cell: (till) => (
        <button type="button" className="btn alt sm" onClick={() => onOpen(till)}>
          Details
        </button>
      ),
    },
  ];
  return (
    <DataTable
      caption="Tills"
      columns={columns}
      rows={tills}
      rowKey={(till) => till.id}
      empty="No till was opened at this station on this day. A till that waits for a decision shows here every day until it is decided."
    />
  );
}

function CountLines({ count }: { count: TillCount }) {
  const line = (label: string, kobo: string, sign = '') => (
    <div className="line">
      <span>{label}</span>
      <span className="r num">
        {sign}
        {naira(kobo)}
      </span>
    </div>
  );
  return (
    <div className="lines">
      {line('Opening float', count.openingFloatKobo)}
      {line('Cash sales', count.cashSalesKobo, '+ ')}
      {line('Cash refunds', count.cashRefundsKobo, '− ')}
      {/* EXP1-03 (P1.6): approved expenses paid from the till's cash. */}
      {BigInt(count.pettyCashKobo ?? '0') !== 0n
        ? line(LESS_EXPENSES, count.pettyCashKobo!, '− ')
        : null}
      <div className="line sum">
        <span>Expected cash</span>
        <span className="r num">{naira(count.expectedCashKobo)}</span>
      </div>
      {line('Cash counted', count.declaredCashKobo)}
      {line('Card', count.cardKobo)}
      {line('Transfer', count.transferKobo)}
      <AfterExpensesLines after={count.afterExpenses} varianceKobo={count.varianceKobo} />
    </div>
  );
}

function countText(count: TillCount): string {
  const counted = `Count ${count.attempt} by ${count.countedBy ?? 'Unknown'}, ${formatLagos(count.closedAt)}`;
  // EXP1-03: the count's band is the one at the close; an expense decided since changed the difference.
  if (!count.decision && count.afterExpenses)
    return `${counted}. An expense decided after the count changed the difference.`;
  if (!count.decision) return `${counted}. ${BAND_TEXT[count.band] ?? ''}.`;
  const what = count.decision.decision === 'accept' ? 'Accepted' : 'Sent back for recount';
  return `${counted}. ${what} by ${count.decision.by ?? 'Unknown'}, ${formatLagos(count.decision.at)}: ${count.decision.comment}`;
}

/** POS-11, BR-SHF-08: accept the difference, or send the till back for a recount. Both need a comment. */
function TillDecision({
  onDecide,
}: {
  onDecide: (decision: 'accept' | 'recount', comment: string) => Promise<void>;
}) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const missing = !comment.trim();
  const decide = async (decision: 'accept' | 'recount') => {
    if (missing || busy) return;
    setBusy(true);
    try {
      await onDecide(decision, comment.trim());
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void decide('accept');
  };
  return (
    <form className="decide" onSubmit={submit}>
      <label htmlFor="till-comment">
        Comment <span className="muted">(needed for both choices)</span>
      </label>
      <input
        id="till-comment"
        className="field"
        placeholder="What did you find?"
        required
        maxLength={300}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
      />
      <div className="buttons">
        <button type="submit" className="btn" disabled={missing || busy}>
          Accept difference
        </button>
        <button
          type="button"
          className="btn alt"
          disabled={missing || busy}
          onClick={() => void decide('recount')}
        >
          Send back for recount
        </button>
      </div>
    </form>
  );
}

/** POS-11: one till: its counts, its sales and, while it waits, the decision. */
export function TillPanel({
  tillId,
  mayDecide,
  onClose,
  onDecided,
}: {
  tillId: string | null;
  /** Whether this person holds the approval permission at the till's station; the server checks the band. */
  mayDecide: (stationId: string) => boolean;
  onClose: () => void;
  onDecided: (text: string) => void;
}) {
  const viewOnly = useViewOnly();

  const load = useCallback(
    () => (tillId ? api.mart.till(tillId) : Promise.resolve(null)),
    [tillId],
  );
  const { data, loadFailed, reload } = useData<TillDetail | null>(load);
  const [problem, setProblem] = useState<string | null>(null);
  const till = data && data.id === tillId ? data : null;
  const last = till?.counts.at(-1) ?? null;
  const waiting = till?.status === 'pending_approval' && last !== null && !last.decision;

  const decide = async (decision: 'accept' | 'recount', comment: string) => {
    if (!till || !last) return;
    setProblem(null);
    try {
      await api.mart.decideTill(till.id, { closingId: last.id, decision, comment });
      onDecided(
        decision === 'accept'
          ? 'Difference accepted. The till is closed.'
          : 'Sent back. The cashier counts again on the station app.',
      );
    } catch (error) {
      setProblem(errorText(error));
    }
  };

  const enter: TerminalEnter = async (label, total, _photo, reason) => {
    if (!till) return false;
    setProblem(null);
    try {
      await api.mart.tillTerminal(till.id, {
        label,
        totalKobo: terminalKobo(total),
        reason,
      });
      reload();
      return true;
    } catch (error) {
      setProblem(errorText(error));
      return false;
    }
  };

  return (
    <Panel
      open={tillId !== null}
      onClose={() => {
        setProblem(null);
        onClose();
      }}
      title={till ? `Till of ${till.cashierName ?? 'Unknown'}` : 'Till'}
      sub={till ? `${till.stationName}, opened ${formatLagos(till.openedAt)}` : undefined}
    >
      {till ? (
        <>
          {till.shiftId ? (
            <p>
              <Chip tone="closed">{FORECOURT_TILL}</Chip>{' '}
              <Link href={`/shifts?shift=${till.shiftId}`}>
                Its cash is in the shift&rsquo;s count. See the shift
              </Link>
            </p>
          ) : (
            <div className="shift-box">
              {/* EXP1-03: the difference that stands now, after any expense decided since the count. */}
              <Difference varianceKobo={last ? differenceNow(last) : null} className="diff-big" />
              <AtCloseNote count={last} words={(kobo) => differenceOf(kobo).words} />
              <p className="muted sm">
                <Chip tone={tillStatus(till).tone}>{tillStatus(till).label}</Chip>
              </p>
            </div>
          )}
          {problem ? (
            <ErrorNote>
              <p>{problem}</p>
            </ErrorNote>
          ) : null}
          {waiting && mayDecide(till.stationId) && !viewOnly ? (
            <TillDecision onDecide={decide} />
          ) : null}
          {last ? <CountLines count={last} /> : <p className="muted">Not counted yet.</p>}
          {till.card ? (
            <>
              <h3>Card terminals</h3>
              <TillCard card={till.card} />
              {till.card.mayEnter && !viewOnly ? (
                <TerminalForm
                  name="this till"
                  card={till.card}
                  mayReplace={till.card.mayReplace}
                  photos={false}
                  onEnter={enter}
                />
              ) : null}
            </>
          ) : null}
          <CashExpenseList expenses={till.expenses} />
          {till.counts.length > 0 ? (
            <>
              <h3>Counts</h3>
              {till.counts.map((count) => (
                <div key={count.id} className="line count-line">
                  <span>
                    <Difference varianceKobo={count.varianceKobo} />
                    <span className="muted sm block">{countText(count)}</span>
                  </span>
                </div>
              ))}
            </>
          ) : null}
          <h3>Sales</h3>
          <p className="muted sm">
            {till.sales} {till.sales === 1 ? 'sale' : 'sales'} for {naira(till.salesKobo)}
            {BigInt(till.returnsKobo) > 0n ? `; returns ${naira(till.returnsKobo)}` : ''}.
          </p>
          {till.saleRows.map((sale) => (
            <div key={sale.id} className="line">
              <span>
                {sale.receiptNo}
                {sale.voided ? <span className="muted"> (voided)</span> : null}
                <span className="muted sm block">
                  {formatLagos(sale.soldAt)} · {sale.methods.join(', ')}
                  {BigInt(sale.discountKobo) > 0n ? ` · discount ${naira(sale.discountKobo)}` : ''}
                  {` · VAT ${naira(sale.vatKobo)}`}
                </span>
              </span>
              <span className={sale.voided ? 'r num muted' : 'r num'}>{naira(sale.totalKobo)}</span>
            </div>
          ))}
        </>
      ) : loadFailed ? (
        <LoadError onRetry={reload}>The till could not be loaded.</LoadError>
      ) : (
        <Loading lines={6} label="Loading the till" />
      )}
    </Panel>
  );
}

/**
 * PRD-GAPS No. 112 (ADR 0038): a shop till's card sales against its terminals. A terminal it shared with the forecourt is
 * checked for the whole day, so that no difference shows at both.
 */
export function TillCard({ card }: { card: NonNullable<TillDetail['card']> }) {
  return (
    <>
      <CardCheck card={card} salesLabel="Card sales of this till" differenceNote={() => null} />
      {card.basis === 'day' ? (
        <p className="muted sm">
          The forecourt used one of these terminals too, so it is checked for the whole day across
          both, in Shift reports.
        </p>
      ) : null}
    </>
  );
}

/** POS-02: a station's quick keys, four pages of twelve. Only someone who sets up the station changes them. */
export function QuickKeysEditor({
  set,
  onSave,
}: {
  set: QuickKeySet;
  onSave: (keys: ReturnType<typeof keysOf>) => void;
}) {
  const viewOnly = useViewOnly();
  const [draft, setDraft] = useState(() => draftOf(set));
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<number | null>(null);
  const [pick, setPick] = useState<DraftKey>({ productId: '', unitId: null });
  const item = set.items.find((each) => each.id === pick.productId);

  const choose = (position: number) => {
    setChosen(position);
    setPick(draft.get(placeOf(page, position)) ?? { productId: '', unitId: null });
  };
  const put = (key: DraftKey | null) => {
    if (chosen === null) return;
    const next = new Map(draft);
    if (key) next.set(placeOf(page, chosen), key);
    else next.delete(placeOf(page, chosen));
    setDraft(next);
    setChosen(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pick.productId) put(pick);
  };

  return (
    <Card
      title="Quick keys"
      sub={
        set.mayEdit
          ? 'Choose a key, then the item and pack it sells. The station app shows the keys after its next sync.'
          : viewOnly
            ? undefined
            : 'Only someone who sets up the station changes the keys.'
      }
      actions={
        set.mayEdit ? (
          <button type="button" className="btn" onClick={() => onSave(keysOf(draft))}>
            Save keys
          </button>
        ) : null
      }
    >
      <Switch
        label="Page"
        value={String(page)}
        onChange={(value) => {
          setPage(Number(value));
          setChosen(null);
        }}
        options={Array.from({ length: QUICK_KEY_PAGES }, (_, i) => ({
          value: String(i + 1),
          label: `Page ${i + 1}`,
        }))}
      />
      <ol className="key-grid" aria-label={`Quick keys, page ${page}`}>
        {Array.from({ length: QUICK_KEYS_PER_PAGE }, (_, i) => {
          const position = i + 1;
          const key = draft.get(placeOf(page, position));
          const label = key ? keyLabel(set, key) : null;
          const body = label ? (
            <>
              <span>{label.name}</span>
              <span className="muted sm">{label.unit}</span>
            </>
          ) : (
            <span className="muted">Empty</span>
          );
          return (
            <li key={position}>
              {set.mayEdit ? (
                <button
                  type="button"
                  className="key"
                  aria-pressed={chosen === position}
                  aria-label={`Key ${position}: ${label ? `${label.name}, ${label.unit}` : 'empty'}`}
                  onClick={() => choose(position)}
                >
                  {body}
                </button>
              ) : (
                <div className="key">{body}</div>
              )}
            </li>
          );
        })}
      </ol>
      {set.mayEdit && chosen !== null ? (
        <form className="limits" onSubmit={submit}>
          <label>
            Item for key {chosen}
            <select
              className="field"
              value={pick.productId}
              onChange={(event) => setPick({ productId: event.target.value, unitId: null })}
            >
              <option value="">Choose an item</option>
              {set.items.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          </label>
          {item && item.packs.length > 0 ? (
            <label>
              Sold as
              <select
                className="field"
                value={pick.unitId ?? ''}
                onChange={(event) => setPick({ ...pick, unitId: event.target.value || null })}
              >
                <option value="">{item.unit}</option>
                {item.packs.map((pack) => (
                  <option key={pack.id} value={pack.id}>
                    {pack.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="buttons">
            <button type="submit" className="btn" disabled={!pick.productId}>
              Put on the key
            </button>
            {draft.has(placeOf(page, chosen)) ? (
              <button type="button" className="btn alt" onClick={() => put(null)}>
                Clear the key
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
      {set.items.length === 0 ? (
        <p className="muted sm">
          No mart items yet. Add them on Products, then come back to put them on keys.
        </p>
      ) : null}
    </Card>
  );
}

/** POS-01, POS-06, POS-09, BR-MRT-04: the till's float, the cashier's limits and the difference limits. */
export function TillLimitsForm({
  settings,
  mayChange,
  onSave,
}: {
  settings: TillSettings;
  mayChange: boolean;
  onSave: (settings: TillSettings) => void;
}) {
  const viewOnly = useViewOnly();
  const text = (kobo: string) => formatNaira(BigInt(kobo));
  const [form, setForm] = useState({
    float: text(settings.tillOpeningFloatKobo),
    discount: percentText(settings.cashierDiscountLimitBp),
    returns: text(settings.cashierReturnLimitKobo),
    tier1: text(settings.tillVarianceTier1Kobo),
    tier2: text(settings.tillVarianceTier2Kobo),
  });
  const [problem, setProblem] = useState<string | null>(null);
  const field = (key: keyof typeof form, label: string) => (
    <label>
      {label}
      <input
        className="field num"
        required
        inputMode="decimal"
        disabled={!mayChange}
        value={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.value })}
      />
    </label>
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      onSave(tillSettingsOf(form));
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  return (
    <Card
      className="limits-card"
      title="Till limits"
      sub={`For every station. ${tillLimitsText(settings)} Tills already closed keep the limits they were closed with.`}
    >
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      <form onSubmit={submit} className="limits">
        {field('float', 'Opening float a till starts with (₦)')}
        {field('discount', 'A cashier gives a discount alone up to (%)')}
        {field('returns', 'A cashier gives a refund alone up to (₦)')}
        {field('tier1', 'A till closes by itself up to (₦)')}
        {field('tier2', 'A station manager approves up to (₦)')}
        {mayChange ? (
          <button type="submit" className="btn">
            Save till limits
          </button>
        ) : viewOnly ? null : (
          <p className="muted sm">Only someone who manages the business settings changes these.</p>
        )}
      </form>
    </Card>
  );
}

/** POS-06: a station's promotions, newest first, with a Stop button for those still to come or running. */
export function PromotionTable({
  rows,
  mayChange,
  onStop,
}: {
  rows: readonly PromotionRow[];
  mayChange: boolean;
  onStop: (row: PromotionRow) => void;
}) {
  const columns: Column<PromotionRow>[] = [
    { label: 'Promotion', title: true, cell: (row) => row.name },
    { label: 'Offer', cell: (row) => promotionOffer(row) },
    {
      label: 'Runs',
      cell: (row) => `${formatLagos(row.startsAt)} to ${formatLagos(row.endsAt)}`,
    },
    {
      label: 'Status',
      cell: (row) => {
        const status = promotionStatus(row);
        return <Chip tone={status.tone}>{status.label}</Chip>;
      },
    },
    { label: 'Given', figure: true, cell: (row) => row.givenCount },
  ];
  if (mayChange)
    columns.push({
      label: 'Stop',
      action: true,
      cell: (row) => {
        const status = promotionStatus(row);
        return status.label === 'Running' || status.label === 'Coming' ? (
          <button type="button" className="btn alt" onClick={() => onStop(row)}>
            Stop
          </button>
        ) : null;
      },
    });
  return (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      empty="No promotions at this station yet."
    />
  );
}

const NO_PROMOTION: PromotionForm = {
  kind: 'buy_x_get_y',
  name: '',
  productId: '',
  buy: '',
  freeProductId: '',
  free: '1',
  minFuel: '',
  startsAt: '',
  endsAt: '',
};

/** POS-06: setting a promotion up. Items come from the station's mart items, in their base units. */
export function PromotionSetup({
  stationId,
  items,
  onCreate,
}: {
  stationId: string;
  items: QuickKeySet['items'];
  onCreate: (input: PromotionInput) => Promise<boolean>;
}) {
  const [form, setForm] = useState<PromotionForm>(NO_PROMOTION);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (key: keyof PromotionForm, value: string) => setForm({ ...form, [key]: value });
  const unitOf = (id: string) => items.find((each) => each.id === id)?.unit ?? '';
  const itemSelect = (key: 'productId' | 'freeProductId', label: string) => (
    <label>
      {label}
      <select
        className="field"
        required
        value={form[key]}
        onChange={(event) => set(key, event.target.value)}
      >
        <option value="">Choose an item</option>
        {items.map((each) => (
          <option key={each.id} value={each.id}>
            {each.name}
          </option>
        ))}
      </select>
    </label>
  );
  const text = (key: keyof PromotionForm, label: string, mode: 'decimal' | 'text' = 'decimal') => (
    <label>
      {label}
      <input
        className={mode === 'decimal' ? 'field num' : 'field'}
        required
        inputMode={mode}
        value={form[key]}
        onChange={(event) => set(key, event.target.value)}
      />
    </label>
  );
  const when = (key: 'startsAt' | 'endsAt', label: string) => (
    <label>
      {label}
      <input
        className="field"
        type="datetime-local"
        required
        value={form[key]}
        onChange={(event) => set(key, event.target.value)}
      />
    </label>
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: PromotionInput;
    try {
      input = promotionInputOf(stationId, form);
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    void onCreate(input).then((done) => {
      if (done) setForm(NO_PROMOTION);
    });
  };
  const unit = (id: string) => (unitOf(id) ? ` (${unitOf(id)})` : '');
  return (
    <Card
      title="New promotion"
      sub="The station app gives the free item at the till while it runs. Times are Lagos time."
    >
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      <form onSubmit={submit} className="limits">
        <Switch
          label="Kind"
          value={form.kind}
          onChange={(kind) => setForm({ ...form, kind })}
          options={[
            { value: 'buy_x_get_y', label: 'Buy some, get one free' },
            { value: 'fuel_free_item', label: 'Free with fuel' },
          ]}
        />
        {text('name', 'Name', 'text')}
        {form.kind === 'buy_x_get_y' ? (
          <>
            {itemSelect('productId', 'Item to buy')}
            {text('buy', `How many to buy${unit(form.productId)}`)}
          </>
        ) : (
          text('minFuel', 'A fuel sale above (₦)')
        )}
        {itemSelect('freeProductId', 'Free item')}
        {text('free', `How many free${unit(form.freeProductId)}`)}
        {when('startsAt', 'Starts')}
        {when('endsAt', 'Ends')}
        <button type="submit" className="btn">
          Add promotion
        </button>
      </form>
    </Card>
  );
}
