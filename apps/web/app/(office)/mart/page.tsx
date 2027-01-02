'use client';

import { Suspense, useCallback, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { tradingDayOf } from '@dip-ledger/domain';
import { PageHead } from '../../../components/PageHead';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import {
  PromotionSetup,
  PromotionTable,
  QuickKeysEditor,
  TillLimitsForm,
  TillPanel,
  TillTable,
} from '../../../components/mart';
import { Card, Loading, LoadError, Switch, Toast } from '../../../components/ui';
import { Outcome, useData, useRefresh } from '../../../components/useData';
import { useTabParam } from '../../../components/useTabParam';
import { tillLimitsText } from '../../../lib/mart';
import { can } from '../../../lib/session';
import { formatDay } from '../../../lib/time';
import { useViewOnly } from '../../../components/plan-access';

type Tab = 'tills' | 'keys' | 'promotions' | 'limits';
const TABS: readonly Tab[] = ['tills', 'keys', 'promotions', 'limits'];
const TAB_LABEL: Record<Tab, string> = {
  tills: 'Tills',
  keys: 'Quick keys',
  promotions: 'Promotions',
  limits: 'Till limits',
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** POS-02, POS-06, POS-11: the mart's tills and their differences, the quick keys and the till limits. */
export default function MartPage() {
  // W150: without the permission, the back office shows its no-access state instead of this page.
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Mart" />
          <Card>
            <Loading lines={6} label="Loading the mart" />
          </Card>
        </>
      }
    >
      <Mart />
    </Suspense>
  );
}

function Mart() {
  const { me, stations, tradingDayStart } = useOffice();
  const viewOnly = useViewOnly();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const [tab, openTab] = useTabParam(TABS);
  const today = tradingDayStart ? tradingDayOf(new Date(), tradingDayStart) : '';
  const asked = params.get('station');
  const stationId = stations.find((each) => each.id === asked)?.id ?? stations[0]?.id ?? '';
  const day = DAY.test(params.get('day') ?? '') ? params.get('day')! : today;

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    const query = next.toString();
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  };

  return (
    <>
      <PageHead title="Mart" />
      <div className="head filters no-print">
        <Switch
          label="Show"
          value={tab}
          onChange={openTab}
          options={TABS.map((each) => ({ value: each, label: TAB_LABEL[each] }))}
        />
        <div className="actions">
          {tab !== 'limits' && stations.length > 1 ? (
            <label className="filter-field">
              <span>Station</span>
              <select
                className="field"
                value={stationId}
                onChange={(event) => setParam('station', event.target.value)}
              >
                {stations.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {tab === 'tills' ? (
            <label className="filter-field">
              <span>Trading day</span>
              <input
                className="field"
                type="date"
                value={day}
                onChange={(event) => setParam('day', event.target.value)}
              />
            </label>
          ) : null}
        </div>
      </div>
      {!stationId && tab !== 'limits' ? (
        <Card>
          <p className="muted">Add a station first: the mart sells at a station.</p>
        </Card>
      ) : tab === 'tills' ? (
        day ? (
          <Tills
            key={`${stationId} ${day}`}
            stationId={stationId}
            day={day}
            asked={params.get('till')}
            mayDecide={(id) => can(me, 'shift.variance.approve.tier1', id)}
          />
        ) : (
          <Card>
            <Loading lines={4} label="Loading the trading day" />
          </Card>
        )
      ) : tab === 'keys' ? (
        <QuickKeys key={stationId} stationId={stationId} />
      ) : tab === 'promotions' ? (
        <Promotions
          key={stationId}
          stationId={stationId}
          mayChange={can(me, 'price.set', stationId) && !viewOnly}
        />
      ) : (
        <Limits mayChange={can(me, 'company.settings.manage') && !viewOnly} />
      )}
    </>
  );
}

function Tills({
  stationId,
  day,
  asked,
  mayDecide,
}: {
  stationId: string;
  day: string;
  /** POS-11, NOT-03: a notification's till, opened in its panel. */
  asked: string | null;
  mayDecide: (stationId: string) => boolean;
}) {
  const load = useCallback(async () => {
    const [tills, settings] = await Promise.all([
      api.mart.tills(stationId, day),
      api.mart.settings(),
    ]);
    return { tills, settings };
  }, [stationId, day]);
  const { data, loadFailed, reload, refresh } = useData(load);
  // RPT-01: the list loads again in the background; an open panel stays as it is.
  useRefresh(refresh);
  const [tillId, setTillId] = useState<string | null>(asked);
  const [toast, setToast] = useState<{ text: string; seq: number } | null>(null);
  return (
    <>
      {toast ? <Toast key={toast.seq}>{toast.text}</Toast> : null}
      <Card title={`Tills on ${formatDay(day)}`}>
        {data ? (
          <>
            <TillTable tills={data.tills} onOpen={(till) => setTillId(till.id)} />
            <p className="sm muted limits-text">{tillLimitsText(data.settings)}</p>
          </>
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The tills could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the tills" />
        )}
      </Card>
      <TillPanel
        tillId={tillId}
        mayDecide={mayDecide}
        onClose={() => setTillId(null)}
        onDecided={(text) => {
          setTillId(null);
          // Section 8: the message shows once the panel has gone, so the dialog never covers it.
          setToast({ text, seq: Date.now() });
          reload();
        }}
      />
    </>
  );
}

function QuickKeys({ stationId }: { stationId: string }) {
  const viewOnly = useViewOnly();
  const load = useCallback(() => api.mart.quickKeys(stationId), [stationId]);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [saved, setSaved] = useState(0);
  return (
    <>
      <Outcome message={message} />
      {data ? (
        <QuickKeysEditor
          key={saved}
          set={viewOnly ? { ...data, mayEdit: false } : data}
          onSave={(keys) =>
            void act(
              async () => api.mart.setQuickKeys({ stationId, keys }),
              'Quick keys saved. The station app shows them after its next sync.',
            ).then((done) => {
              if (done) setSaved((n) => n + 1);
            })
          }
        />
      ) : loadFailed ? (
        <Card>
          <LoadError onRetry={reload}>The quick keys could not be loaded.</LoadError>
        </Card>
      ) : (
        <Card>
          <Loading lines={6} label="Loading the quick keys" />
        </Card>
      )}
    </>
  );
}

function Promotions({ stationId, mayChange }: { stationId: string; mayChange: boolean }) {
  const viewOnly = useViewOnly();
  const load = useCallback(async () => {
    const [rows, keys] = await Promise.all([
      api.mart.promotions(stationId),
      mayChange ? api.mart.quickKeys(stationId) : null,
    ]);
    return { rows, items: keys?.items ?? [] };
  }, [stationId, mayChange]);
  const { data, act, message, loadFailed, reload } = useData(load);
  return (
    <>
      <Outcome message={message} />
      <Card title="Promotions">
        {data ? (
          <PromotionTable
            rows={data.rows}
            mayChange={mayChange}
            onStop={(row) =>
              void act(
                async () => api.mart.stopPromotion(row.id),
                `${row.name} stopped. Tills stop giving it after their next sync.`,
              )
            }
          />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The promotions could not be loaded.</LoadError>
        ) : (
          <Loading lines={4} label="Loading the promotions" />
        )}
        {!mayChange && !viewOnly ? (
          <p className="muted sm">Only someone who sets prices sets promotions up.</p>
        ) : null}
      </Card>
      {data && mayChange ? (
        <PromotionSetup
          stationId={stationId}
          items={data.items}
          onCreate={(input) =>
            act(
              async () => api.mart.createPromotion(input),
              `${input.name} added. Tills give it after their next sync.`,
            )
          }
        />
      ) : null}
    </>
  );
}

function Limits({ mayChange }: { mayChange: boolean }) {
  const load = useCallback(() => api.mart.settings(), []);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [saved, setSaved] = useState(0);
  return (
    <>
      <Outcome message={message} />
      {data ? (
        <TillLimitsForm
          key={saved}
          settings={data}
          mayChange={mayChange}
          onSave={(settings) =>
            void act(
              async () => api.mart.updateSettings(settings),
              'Till limits saved. Devices use them after their next sync.',
            ).then((done) => {
              if (done) setSaved((n) => n + 1);
            })
          }
        />
      ) : loadFailed ? (
        <Card>
          <LoadError onRetry={reload}>The till limits could not be loaded.</LoadError>
        </Card>
      ) : (
        <Card>
          <Loading lines={6} label="Loading the till limits" />
        </Card>
      )}
    </>
  );
}
