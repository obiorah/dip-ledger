'use client';

import { Suspense, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { tradingDayOf } from '@dip-ledger/domain';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import {
  BankAccountsCard,
  LodgementDaysTable,
  LodgementStarts,
  LodgementTable,
  RecordLodgementForm,
} from '../../../components/bank-lodgements';
import { Statements } from '../../../components/bank-statements';
import { Transfers } from '../../../components/bank-transfers';
import { archiveQuestion, useConfirm } from '../../../components/Confirm';
import { PageHead } from '../../../components/PageHead';
import { PeriodFilters } from '../../../components/PeriodFilters';
import { Card, Loading, LoadError, Switch } from '../../../components/ui';
import { errorText, Outcome, useData } from '../../../components/useData';
import { useTabParam } from '../../../components/useTabParam';
import { dayPlus, naira } from '../../../lib/expenses';
import { storeLodgementSlip } from '../../../lib/photo';
import { can } from '../../../lib/session';
import { Writes, useViewOnly } from '../../../components/plan-access';

type Tab = 'lodgements' | 'transfers' | 'statements' | 'accounts';
const TABS: readonly Tab[] = ['lodgements', 'transfers', 'statements', 'accounts'];
const TAB_LABEL: Record<Tab, string> = {
  lodgements: 'Lodgements',
  transfers: 'Transfers',
  statements: 'Statements',
  accounts: 'Accounts',
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** RPT-09 (P1.7): cash to lodge and lodgements, transfers against the bank's statements, and the bank accounts. */
export default function BankPage() {
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Bank" />
          <Card>
            <Loading lines={6} label="Loading the bank page" />
          </Card>
        </>
      }
    >
      <Bank />
    </Suspense>
  );
}

function Bank() {
  const { me, stations, tradingDayStart } = useOffice();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  // Owners and accountants record; a manager looks at their own station.
  const records = can(me, 'reports.company.view');
  const tabs = records ? TABS : TABS.slice(0, 1);
  const [tab, openTab] = useTabParam(tabs);
  const today = tradingDayStart ? tradingDayOf(new Date(), tradingDayStart) : '';
  const to = DAY.test(params.get('to') ?? '') ? params.get('to')! : today;
  const from = DAY.test(params.get('from') ?? '')
    ? params.get('from')!
    : to
      ? dayPlus(to, -13)
      : '';
  const stationId = stations.find((each) => each.id === params.get('station'))?.id ?? '';
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    const query = next.toString();
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  };
  return (
    <>
      <PageHead title="Bank" />
      <div className="head filters no-print">
        {tabs.length > 1 ? (
          <Switch
            label="Show"
            value={tab}
            onChange={openTab}
            options={tabs.map((each) => ({ value: each, label: TAB_LABEL[each] }))}
          />
        ) : null}
        {tab === 'lodgements' || tab === 'transfers' ? (
          <PeriodFilters
            // The bank's lines belong to no station, so transfers are matched for all of them together.
            stations={tab === 'lodgements' ? stations : []}
            stationId={stationId}
            from={from}
            to={to}
            onChange={setParam}
          />
        ) : null}
      </div>
      {tab === 'accounts' ? (
        <Accounts />
      ) : tab === 'statements' ? (
        <Statements />
      ) : tab === 'transfers' && from && to ? (
        <Transfers key={`${from} ${to}`} from={from} to={to} />
      ) : from && to ? (
        <Lodgements
          key={`${stationId} ${from} ${to}`}
          from={from}
          to={to}
          stationId={stationId}
          records={records}
        />
      ) : (
        <Card>
          <Loading lines={4} label="Loading the trading day" />
        </Card>
      )}
    </>
  );
}

function Lodgements({
  from,
  to,
  stationId,
  records,
}: {
  from: string;
  to: string;
  stationId: string;
  records: boolean;
}) {
  const { me, stations } = useOffice();
  const viewOnly = useViewOnly();
  const load = useCallback(async () => {
    const [page, accounts] = await Promise.all([
      api.bank.lodgements({ from, to, stationId: stationId || undefined }),
      records ? api.bank.accounts() : Promise.resolve([]),
    ]);
    return { page, accounts };
  }, [from, to, stationId, records]);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [, dialog, askText] = useConfirm();
  const names = useMemo(() => new Map(stations.map((each) => [each.id, each.name])), [stations]);
  if (!data)
    return (
      <Card>
        {loadFailed ? (
          <LoadError onRetry={reload}>The lodgements could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the lodgements" />
        )}
      </Card>
    );
  const query = `from=${from}&to=${to}${stationId ? `&station=${stationId}` : ''}`;
  return (
    <>
      <Outcome message={message} />
      {dialog}
      {records ? (
        <Writes>
          <RecordLodgementForm
            stations={stationId ? stations.filter((each) => each.id === stationId) : stations}
            accounts={data.accounts}
            days={data.page.days}
            today={tradingDayOf(new Date(), '00:00')}
            onRecord={(input, slip) =>
              act(
                async () => {
                  await api.bank.lodge(input);
                  if (!slip) return;
                  await storeLodgementSlip(api, input.id, slip).catch((error: unknown) => {
                    // NFR-22: the lodgement stands; sent again with the same id, only the photo is new.
                    throw new Error(
                      `The lodgement is recorded, but not its photo: ${errorText(error)} Press Record lodgement again, or add the photo in the list later.`,
                    );
                  });
                },
                `${naira(input.amountKobo)} lodged.`,
              )
            }
          />
        </Writes>
      ) : null}
      <Card
        title="Cash to lodge"
        sub="What the shifts and tills of each day counted, and what was lodged for it. Short is still to lodge."
        actions={
          <>
            <Link className="btn alt" href={`/reports/cash-lodged?${query}`}>
              Report and export
            </Link>
            <Link className="btn alt" href={`/reports/card-check?${query}`}>
              Card sales
            </Link>
          </>
        }
      >
        <LodgementDaysTable days={data.page.days} starts={data.page.starts} stations={names} />
        <LodgementStarts
          starts={data.page.starts}
          stations={names}
          today={to}
          onSet={
            can(me, 'company.settings.manage') && !viewOnly
              ? (station, startDay) =>
                  void act(
                    () => api.bank.setLodgementStart({ stationId: station, startDay }),
                    'Start day saved.',
                  )
              : undefined
          }
        />
      </Card>
      <Card title="Lodgements">
        <LodgementTable
          lodgements={data.page.lodgements}
          onReverse={
            records && !viewOnly
              ? async (lodgement) => {
                  const reason = await askText({
                    text: `Reverse ${naira(lodgement.amountKobo)}, ${lodgement.reference}?`,
                    yes: 'Reverse',
                    no: 'Not now',
                    detail: 'It stays in the list and counts nowhere. Say why.',
                    field: { label: 'Why it is reversed', value: '', maxLength: 300 },
                  });
                  if (reason)
                    await act(
                      () => api.bank.reverseLodgement(lodgement.id, reason),
                      `${naira(lodgement.amountKobo)} reversed.`,
                    );
                }
              : undefined
          }
          onSlip={
            records && !viewOnly
              ? (lodgement, file) =>
                  void act(() => storeLodgementSlip(api, lodgement.id, file), 'Photo kept.')
              : undefined
          }
        />
      </Card>
    </>
  );
}

function Accounts() {
  const load = useCallback(() => api.bank.accounts(), []);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [ask, dialog] = useConfirm();
  return (
    <>
      <Outcome message={message} />
      {dialog}
      {data ? (
        <BankAccountsCard
          accounts={data}
          onAdd={(input) => act(() => api.bank.addAccount(input), `${input.name} added.`)}
          onArchive={async (account, archived) => {
            if (archived && !(await ask(archiveQuestion(account.name)))) return;
            await act(
              () => api.bank.archiveAccount(account.id, archived),
              archived ? `${account.name} archived.` : `${account.name} is in use again.`,
            );
          }}
        />
      ) : (
        <Card>
          {loadFailed ? (
            <LoadError onRetry={reload}>The accounts could not be loaded.</LoadError>
          ) : (
            <Loading lines={4} label="Loading the accounts" />
          )}
        </Card>
      )}
    </>
  );
}
