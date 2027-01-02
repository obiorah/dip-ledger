'use client';

import { Suspense, useCallback, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { ExpenseApproverOption, ExpenseSummary } from '@dip-ledger/contracts';
import { EXPENSE_STATUS_VALUES } from '@dip-ledger/contracts';
import { tradingDayOf } from '@dip-ledger/domain';
import { PageHead } from '../../../components/PageHead';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { renameQuestion, useConfirm } from '../../../components/Confirm';
import {
  CategoryForm,
  CategoryTable,
  ExpenseTable,
  LimitForm,
  RecordExpenseForm,
  TotalsTable,
} from '../../../components/expenses';
import { Card, Loading, LoadError, Switch } from '../../../components/ui';
import { Outcome, useData, useRefresh } from '../../../components/useData';
import { useTabParam } from '../../../components/useTabParam';
import {
  dayPlus,
  DECISION_OF,
  decidedToast,
  naira,
  recordStations,
  sortedCategories,
  STATUS_CHIP,
  type ExpenseAction,
  type ExpenseStatus,
} from '../../../lib/expenses';
import { can } from '../../../lib/session';
import { Writes } from '../../../components/plan-access';

type Tab = 'expenses' | 'totals' | 'categories' | 'limits';
const TABS: readonly Tab[] = ['expenses', 'totals', 'categories', 'limits'];
const TAB_LABEL: Record<Tab, string> = {
  expenses: 'Expenses',
  totals: 'Totals',
  categories: 'Categories',
  limits: 'Limits',
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** EXP1-01, EXP1-02, EXP1-05: the stations' expenses and their decisions, totals, categories and limits. */
export default function ExpensesPage() {
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Expenses" />
          <Card>
            <Loading lines={6} label="Loading the expenses" />
          </Card>
        </>
      }
    >
      <Expenses />
    </Suspense>
  );
}

function Expenses() {
  const { me, stations, tradingDayStart } = useOffice();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  // ROLE-06: categories and limits are the owner's (company.settings.manage); others see two tabs.
  const keeps = can(me, 'company.settings.manage');
  const tabs = keeps ? TABS : TABS.slice(0, 2);
  const [tab, openTab] = useTabParam(tabs);
  const today = tradingDayStart ? tradingDayOf(new Date(), tradingDayStart) : '';
  const to = DAY.test(params.get('to') ?? '') ? params.get('to')! : today;
  const from = DAY.test(params.get('from') ?? '') ? params.get('from')! : to ? dayPlus(to, -6) : '';
  const asked = params.get('station');
  const stationId = stations.find((each) => each.id === asked)?.id ?? '';
  const askedStatus = params.get('status');
  const status = EXPENSE_STATUS_VALUES.find((each) => each === askedStatus) ?? '';

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    const query = next.toString();
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  };
  const period = tab === 'expenses' || tab === 'totals';

  return (
    <>
      <PageHead title="Expenses" />
      <div className="head filters no-print">
        <Switch
          label="Show"
          value={tab}
          onChange={openTab}
          options={tabs.map((each) => ({ value: each, label: TAB_LABEL[each] }))}
        />
        {period ? (
          <div className="actions">
            {stations.length > 1 ? (
              <label className="filter-field">
                <span>Station</span>
                <select
                  className="field"
                  value={stationId}
                  onChange={(event) => setParam('station', event.target.value)}
                >
                  <option value="">All stations</option>
                  {stations.map((each) => (
                    <option key={each.id} value={each.id}>
                      {each.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="filter-field">
              <span>From</span>
              <input
                className="field"
                type="date"
                value={from}
                onChange={(event) => setParam('from', event.target.value)}
              />
            </label>
            <label className="filter-field">
              <span>To</span>
              <input
                className="field"
                type="date"
                value={to}
                onChange={(event) => setParam('to', event.target.value)}
              />
            </label>
            {tab === 'expenses' ? (
              <label className="filter-field">
                <span>Status</span>
                <select
                  className="field"
                  value={status}
                  onChange={(event) => setParam('status', event.target.value)}
                >
                  <option value="">Every status</option>
                  {EXPENSE_STATUS_VALUES.map((each) => (
                    <option key={each} value={each}>
                      {STATUS_CHIP[each].text}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
        ) : null}
      </div>
      {period ? (
        from && to ? (
          <Period
            key={`${stationId} ${from} ${to} ${status}`}
            tab={tab}
            from={from}
            to={to}
            stationId={stationId}
            status={status}
          />
        ) : (
          <Card>
            <Loading lines={4} label="Loading the trading day" />
          </Card>
        )
      ) : tab === 'categories' ? (
        <Categories />
      ) : (
        <Limits />
      )}
    </>
  );
}

function Period({
  tab,
  from,
  to,
  stationId,
  status,
}: {
  tab: 'expenses' | 'totals';
  from: string;
  to: string;
  stationId: string;
  status: ExpenseStatus | '';
}) {
  const { me, stations } = useOffice();
  // EXP1-01 (CTO, 1 Jan 2027): those who request expenses for a station or the company record them here.
  const recordable = useMemo(() => recordStations(me?.roles ?? [], stations), [me, stations]);
  const load = useCallback(async () => {
    const [page, categories] = await Promise.all([
      api.expenses.page({
        from,
        to,
        stationId: stationId || undefined,
        status: status || undefined,
      }),
      api.expenses.categories(),
    ]);
    return { page, categories };
  }, [from, to, stationId, status]);
  const { data, act, message, loadFailed, reload, refresh } = useData(load);
  // RPT-01: new expenses come in from the stations while the page is open.
  useRefresh(refresh);
  const [ask, dialog, askText] = useConfirm();
  const names = useMemo(
    () => ({
      stations: new Map(stations.map((each) => [each.id, each.name])),
      categories: new Map((data?.categories ?? []).map((each) => [each.id, each.name])),
    }),
    [stations, data],
  );

  const decide = async (action: ExpenseAction, expense: ExpenseSummary) => {
    const what = `${expense.categoryName}, ${naira(expense.amountKobo)} to ${expense.payee}`;
    let reason: string | null = null;
    if (action === 'reverse') {
      // EXP1-03: reversing an approved expense needs a reason; the cash it took off is counted again.
      reason = await askText({
        text: `Reverse ${what}?`,
        yes: 'Reverse',
        no: 'Not now',
        detail: 'It stops counting in the cash and the totals. Say why.',
        field: { label: 'Why it is reversed', value: '', maxLength: 300 },
      });
      if (!reason) return;
    } else if (action !== 'approve') {
      const yes = await ask({
        text: action === 'reject' ? `Reject ${what}?` : `Withdraw ${what}?`,
        yes: action === 'reject' ? 'Reject' : 'Withdraw',
      });
      if (!yes) return;
    }
    await act(
      () => api.expenses.decide(expense.id, { decision: DECISION_OF[action], reason }),
      decidedToast(action, expense),
    );
  };

  if (!data)
    return (
      <Card>
        {loadFailed ? (
          <LoadError onRetry={reload}>The expenses could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the expenses" />
        )}
      </Card>
    );
  return (
    <>
      <Outcome message={message} />
      {dialog}
      {tab === 'expenses' && recordable.length > 0 ? (
        <Writes>
          <RecordExpenseForm
            stations={recordable}
            categories={data.categories}
            today={tradingDayOf(new Date(), '00:00')}
            onRecord={(input) =>
              act(
                () => api.expenses.record(input),
                `${naira(input.amount_kobo)} to ${input.payee} recorded.`,
              )
            }
          />
        </Writes>
      ) : null}
      {tab === 'expenses' ? (
        <Card
          title="Expenses"
          sub="Only approved expenses come off the cash and count in the totals. Withdrawn and reversed ones count nowhere."
        >
          <ExpenseTable expenses={data.page.expenses} onAction={(a, e) => void decide(a, e)} />
        </Card>
      ) : (
        <>
          <TotalsTable title="Category" rows={data.page.byCategory} names={names} />
          <TotalsTable title="Station" rows={data.page.byStation} names={names} />
          <TotalsTable title="Day" rows={data.page.byDay} names={names} />
        </>
      )}
    </>
  );
}

function Categories() {
  const load = useCallback(async () => sortedCategories(await api.expenses.categories()), []);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [ask, dialog, askText] = useConfirm();
  return (
    <>
      <Outcome message={message} />
      {dialog}
      <Card
        title="Categories"
        sub="Nothing is deleted: an archived category keeps its expenses, and station apps stop offering it after their next sync."
      >
        {data ? (
          <CategoryTable
            categories={data}
            onRename={async (category) => {
              const name = await askText(renameQuestion(category.name));
              if (name && name !== category.name)
                await act(
                  () => api.expenses.changeCategory(category.id, { name }),
                  `${category.name} is now ${name}.`,
                );
            }}
            onArchive={async (category, archived) => {
              if (
                archived &&
                !(await ask({
                  text: `Archive ${category.name}? Its expenses are kept.`,
                  yes: 'Archive',
                }))
              )
                return;
              await act(
                () => api.expenses.changeCategory(category.id, { archived }),
                archived ? `${category.name} archived.` : `${category.name} is in use again.`,
              );
            }}
          />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The categories could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the categories" />
        )}
      </Card>
      {data ? (
        <Writes>
          <CategoryForm
            onAdd={(input) =>
              act(() => api.expenses.addCategory(input), `${input.name.trim()} added.`)
            }
          />
        </Writes>
      ) : null}
    </>
  );
}

function Limits() {
  const { stationName } = useOffice();
  const load = useCallback(async () => {
    const settings = await api.expenses.settings();
    const approvers = await Promise.all(
      settings.map((each) => api.expenses.approvers(each.stationId)),
    );
    return settings.map((setting, i) => ({
      setting,
      approvers: approvers[i] as ExpenseApproverOption[],
    }));
  }, []);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [saved, setSaved] = useState(0);
  return (
    <>
      <Outcome message={message} />
      {data ? (
        data.length === 0 ? (
          <Card>
            <p className="muted">Add a station first: each station has its own limit.</p>
          </Card>
        ) : (
          data.map(({ setting, approvers }) => (
            <Writes key={`${setting.stationId} ${saved}`}>
              <LimitForm
                setting={setting}
                stationName={stationName(setting.stationId)}
                approvers={approvers}
                onSave={(input) =>
                  void act(
                    () => api.expenses.setSetting(setting.stationId, input),
                    `${stationName(setting.stationId)}: limit saved. Station apps use it after their next sync.`,
                  ).then((done) => {
                    if (done) setSaved((n) => n + 1);
                  })
                }
              />
            </Writes>
          ))
        )
      ) : loadFailed ? (
        <Card>
          <LoadError onRetry={reload}>The limits could not be loaded.</LoadError>
        </Card>
      ) : (
        <Card>
          <Loading lines={6} label="Loading the limits" />
        </Card>
      )}
    </>
  );
}
