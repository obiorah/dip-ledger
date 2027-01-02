'use client';

// EXP1-01, EXP1-02, EXP1-05 (P1.6): the parts of the Expenses page: the list with its decisions, the totals
// by category, station and day, and the owner's categories and station limits.
import { useState, type FormEvent } from 'react';
import type {
  DocumentItem,
  ExpenseApproverOption,
  ExpenseCategory,
  ExpenseSettingSummary,
  ExpenseSummary,
  ExpenseTotalRow,
} from '@dip-ledger/contracts';
import { formatNaira } from '@dip-ledger/domain';
import {
  ACTION_LABEL,
  actionsOf,
  decidedText,
  KIND_TEXT,
  limitText,
  naira,
  recordInputOf,
  settingInputOf,
  sortedCategories,
  SOURCE_TEXT,
  STATUS_CHIP,
  sumOf,
  totalName,
  type ExpenseAction,
  type RecordForm,
} from '../lib/expenses';
import type { WebExpenseInput } from '../lib/expenses-api';
import { formatDay, formatLagos } from '../lib/time';
import { api } from './api-client';
import { PhotoGallery } from './shift-photos';
import { errorText } from './useData';
import { Card, Chip, DataTable, ErrorNote, Loading, type Column } from './ui';
import { useReadColumns } from './plan-access';

/** EXP1-02: the expenses of the period, newest first, with what the person may do with each. */
export function ExpenseTable({
  expenses,
  onAction,
}: {
  expenses: readonly ExpenseSummary[];
  onAction: (action: ExpenseAction, expense: ExpenseSummary) => void;
}) {
  const columns: Column<ExpenseSummary>[] = [
    {
      label: 'Expense',
      title: true,
      cell: (row) => (
        <>
          <strong>{row.categoryName}</strong> to {row.payee}
          {row.note ? <span className="muted sm block">{row.note}</span> : null}
        </>
      ),
    },
    { label: 'Amount', figure: true, cell: (row) => naira(row.amountKobo) },
    { label: 'Station', cell: (row) => row.stationName },
    { label: 'Paid from', cell: (row) => SOURCE_TEXT[row.source] },
    {
      label: 'Made',
      cell: (row) => (
        <>
          {row.madeBy}
          <span className="muted sm block">{formatLagos(row.madeAt)}</span>
        </>
      ),
    },
    {
      label: 'Status',
      cell: (row) => (
        <>
          <Chip tone={STATUS_CHIP[row.status].tone}>{STATUS_CHIP[row.status].text}</Chip>
          {decidedText(row) ? <span className="muted sm block">{decidedText(row)}</span> : null}
        </>
      ),
    },
    {
      label: 'Receipt',
      cell: (row) => (row.hasReceipt ? <ReceiptButton expense={row} /> : 'None kept'),
    },
    {
      label: 'Actions',
      action: true,
      cell: (row) => (
        <span className="actions">
          {actionsOf(row).map((action) => (
            <button
              key={action}
              type="button"
              className={action === 'approve' ? 'btn' : 'btn alt'}
              onClick={() => onAction(action, row)}
            >
              {ACTION_LABEL[action]}
            </button>
          ))}
        </span>
      ),
    },
  ];
  return (
    <DataTable
      columns={useReadColumns(columns)}
      rows={expenses}
      rowKey={(row) => row.id}
      caption="Expenses"
      empty="Expenses made at the stations in this period appear here."
    />
  );
}

/** NFR-22: the receipt photo of an expense, loaded only when asked for. */
function ReceiptButton({ expense }: { expense: ExpenseSummary }) {
  const [state, setState] = useState<
    | { kind: 'closed' }
    | { kind: 'loading' }
    | { kind: 'failed'; text: string }
    | { kind: 'shown'; photos: DocumentItem[] }
  >({ kind: 'closed' });
  const load = async () => {
    setState({ kind: 'loading' });
    try {
      const list = await api.documents('expense_receipt', expense.id);
      setState({ kind: 'shown', photos: list.documents });
    } catch (failure) {
      setState({ kind: 'failed', text: errorText(failure) });
    }
  };
  if (state.kind === 'closed')
    return (
      <button type="button" className="btn alt no-print" onClick={load}>
        See receipt
      </button>
    );
  if (state.kind === 'loading') return <Loading lines={1} label="Loading the receipt" />;
  if (state.kind === 'failed')
    return (
      <ErrorNote>
        <p>{state.text}</p>
        <button type="button" className="btn alt" onClick={load}>
          Try again
        </button>
      </ErrorNote>
    );
  return (
    <PhotoGallery
      photos={state.photos.map((item) => ({ item, caption: `Receipt, ${expense.payee}` }))}
    />
  );
}

/** EXP1-05: one table of totals, by category, station or day, with its sum at the foot. */
export function TotalsTable({
  title,
  rows,
  names,
}: {
  title: string;
  rows: readonly ExpenseTotalRow[];
  names: { stations: Map<string, string>; categories: Map<string, string> };
}) {
  const nameOf = (row: ExpenseTotalRow) => totalName(row, names, formatDay);
  const columns: Column<ExpenseTotalRow>[] = [
    { label: title, title: true, cell: nameOf },
    { label: 'Approved', figure: true, cell: (row) => naira(row.approvedKobo) },
    { label: 'Waiting', figure: true, cell: (row) => naira(row.pendingKobo) },
    { label: 'Rejected', figure: true, cell: (row) => naira(row.rejectedKobo) },
    { label: 'Expenses', figure: true, cell: (row) => String(row.count) },
  ];
  const sum = sumOf(rows);
  return (
    <Card title={`By ${title.toLowerCase()}`}>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={nameOf}
        caption={`Totals by ${title.toLowerCase()}`}
        empty="No expenses in this period."
        footer={
          rows.length > 1
            ? [
                'Total',
                naira(sum.approvedKobo),
                naira(sum.pendingKobo),
                naira(sum.rejectedKobo),
                String(sum.count),
              ]
            : undefined
        }
      />
    </Card>
  );
}

/** EXP1-01: the categories, with rename, archive and bring back for the owner. */
export function CategoryTable({
  categories,
  onRename,
  onArchive,
}: {
  categories: readonly ExpenseCategory[];
  onRename: (category: ExpenseCategory) => void;
  onArchive: (category: ExpenseCategory, archived: boolean) => void;
}) {
  const columns: Column<ExpenseCategory>[] = [
    {
      label: 'Category',
      title: true,
      cell: (row) => (
        <>
          {row.name}
          {row.presetKey ? <span className="muted sm"> (preset)</span> : null}
        </>
      ),
    },
    { label: 'Kind', cell: (row) => KIND_TEXT[row.kind] },
    {
      label: 'State',
      cell: (row) =>
        row.archived ? <Chip tone="plain">Archived</Chip> : <Chip tone="open">In use</Chip>,
    },
    {
      label: 'Actions',
      action: true,
      cell: (row) => (
        <span className="actions">
          <button type="button" className="btn alt" onClick={() => onRename(row)}>
            Rename
          </button>
          <button type="button" className="btn alt" onClick={() => onArchive(row, !row.archived)}>
            {row.archived ? 'Bring back' : 'Archive'}
          </button>
        </span>
      ),
    },
  ];
  return (
    <DataTable
      columns={useReadColumns(columns)}
      rows={categories}
      rowKey={(row) => row.id}
      caption="Expense categories"
      empty="The categories expenses are made under appear here."
    />
  );
}

/** EXP1-01: a new category. */
export function CategoryForm({
  onAdd,
}: {
  onAdd: (input: { kind: ExpenseCategory['kind']; name: string }) => Promise<boolean>;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ExpenseCategory['kind']>('operational');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onAdd({ kind, name })) setName('');
  };
  return (
    <Card title="Add a category" sub="Station apps show it after their next sync.">
      <form onSubmit={submit} className="limits">
        <label>
          Name
          <input
            className="field"
            required
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          Kind
          <select
            className="field"
            value={kind}
            onChange={(event) => setKind(event.target.value as ExpenseCategory['kind'])}
          >
            <option value="operational">{KIND_TEXT.operational}</option>
            <option value="administrative">{KIND_TEXT.administrative}</option>
          </select>
        </label>
        <button type="submit" className="btn">
          Add category
        </button>
      </form>
    </Card>
  );
}

/**
 * EXP1-01 (CTO, 1 Jan 2027): "Record an expense" in the back office, for a bank transfer or a card payment.
 * Cash from a shift or a till is recorded on the station's phone. The same limits and approvals apply.
 */
export function RecordExpenseForm({
  stations,
  categories,
  today,
  onRecord,
}: {
  stations: readonly { id: string; name: string }[];
  categories: readonly ExpenseCategory[];
  /** Today in Lagos: the latest day it can have been spent. */
  today: string;
  onRecord: (input: WebExpenseInput) => Promise<boolean>;
}) {
  const blank = (): RecordForm => ({
    stationId: stations.length === 1 ? (stations[0]?.id ?? '') : '',
    categoryId: '',
    amount: '',
    payee: '',
    source: 'bank_transfer',
    spentOn: today,
    note: '',
  });
  const [form, setForm] = useState<RecordForm>(blank);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inUse = sortedCategories(categories.filter((each) => !each.archived));
  const set = <K extends keyof RecordForm>(key: K, value: RecordForm[K]) =>
    setForm((was) => ({ ...was, [key]: value }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: WebExpenseInput;
    try {
      input = recordInputOf(id, form, new Date());
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    setBusy(true);
    const done = await onRecord(input);
    setBusy(false);
    if (done) {
      setForm(blank());
      setId(crypto.randomUUID());
    }
  };
  return (
    <Card
      title="Record an expense"
      sub="For a bank transfer or a card payment. Cash from a shift or a till is recorded on the station's phone. The station's limit and approvals apply."
    >
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      <form onSubmit={(event) => void submit(event)} className="limits">
        {stations.length > 1 ? (
          <label>
            Station
            <select
              className="field"
              required
              value={form.stationId}
              onChange={(event) => set('stationId', event.target.value)}
            >
              <option value="">Choose the station</option>
              {stations.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          Category
          <select
            className="field"
            required
            value={form.categoryId}
            onChange={(event) => set('categoryId', event.target.value)}
          >
            <option value="">Choose a category</option>
            {inUse.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Amount (₦)
          <input
            className="field num"
            required
            inputMode="decimal"
            value={form.amount}
            onChange={(event) => set('amount', event.target.value)}
          />
        </label>
        <label>
          Paid to
          <input
            className="field"
            required
            maxLength={100}
            value={form.payee}
            onChange={(event) => set('payee', event.target.value)}
          />
        </label>
        <label>
          Paid by
          <select
            className="field"
            value={form.source}
            onChange={(event) => set('source', event.target.value as RecordForm['source'])}
          >
            <option value="bank_transfer">{SOURCE_TEXT.bank_transfer}</option>
            <option value="card">{SOURCE_TEXT.card}</option>
          </select>
        </label>
        <label>
          Day it was spent
          <input
            className="field"
            type="date"
            required
            max={today}
            value={form.spentOn}
            onChange={(event) => set('spentOn', event.target.value)}
          />
        </label>
        <label>
          Note (optional)
          <input
            className="field"
            maxLength={300}
            value={form.note}
            onChange={(event) => set('note', event.target.value)}
          />
        </label>
        <button type="submit" className="btn" disabled={busy}>
          Record expense
        </button>
      </form>
    </Card>
  );
}

/** EXP1-02: a station's limit and named approver, for the owner to change. */
export function LimitForm({
  setting,
  stationName,
  approvers,
  onSave,
}: {
  setting: ExpenseSettingSummary;
  stationName: string;
  approvers: readonly ExpenseApproverOption[] | null;
  onSave: (input: { auto_approve_limit_kobo: string; approver_id: string | null }) => void;
}) {
  const [limit, setLimit] = useState(formatNaira(BigInt(setting.autoApproveLimitKobo)));
  const [approverId, setApproverId] = useState(setting.approverId ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      onSave(settingInputOf({ limit, approverId }));
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  return (
    <Card
      className="limits-card"
      title={stationName}
      sub={`${limitText(setting)} ${
        setting.effectiveFrom
          ? `In force since ${formatLagos(setting.effectiveFrom)}.`
          : 'This is the default limit.'
      } Expenses already made keep the limit in force when they were made.`}
    >
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      <form onSubmit={submit} className="limits">
        <label>
          An expense is approved by itself up to (₦)
          <input
            className="field num"
            required
            inputMode="decimal"
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
          />
        </label>
        <label>
          Named approver, who also decides above the limit
          <select
            className="field"
            value={approverId}
            disabled={approvers === null}
            onChange={(event) => setApproverId(event.target.value)}
          >
            <option value="">No one named: the owners decide</option>
            {(approvers ?? []).map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn">
          Save {stationName}
        </button>
      </form>
    </Card>
  );
}
