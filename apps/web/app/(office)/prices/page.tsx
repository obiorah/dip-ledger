'use client';

import type { FeatureKey } from '@dip-ledger/domain';
import { PageHead } from '../../../components/PageHead';
import { Suspense, useCallback, useState, type FormEvent } from 'react';
import type { CatalogueRow, PriceHistoryFilters } from '../../../lib/setup';
import { api } from '../../../components/api-client';
import {
  cancelQuestion,
  PriceHistoryTable,
  PriceTable,
  ReturnDialog,
  ScheduledPrices,
  type ReturnTarget,
} from '../../../components/prices';
import { useConfirm } from '../../../components/Confirm';
import { SetPriceForm } from '../../../components/SetPriceForm';
import { Card, Loading, LoadError, Switch } from '../../../components/ui';
import { Outcome, saveFile, useData } from '../../../components/useData';
import { FeaturePart, useViewOnly } from '../../../components/plan-access';
import { usePlanTabs } from '../../../components/usePlanTabs';

const PRICE_TABS = ['fuel', 'mart', 'history'] as const;
type Tab = (typeof PRICE_TABS)[number];
/** BIL-08: a price is set for what the plan has; the history of prices is for everyone. */
const TAB_FEATURE: Partial<Record<Tab, readonly FeatureKey[]>> = {
  fuel: ['forecourt.shifts'],
  mart: ['mart.pos'],
};
const TAB_LABEL: Record<Tab, string> = {
  fuel: 'Fuel prices',
  mart: 'Mart prices',
  history: 'History',
};

/** SET-10 to SET-13. */
export default function PricesPage() {
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Prices" />
          <Card>
            <Loading lines={4} label="Loading the prices" />
          </Card>
        </>
      }
    >
      <PricesTabs />
    </Suspense>
  );
}

function PricesTabs() {
  // README section 8: each tab has its own address, so Back goes to the tab before.
  const [tab, setTab, tabs] = usePlanTabs(PRICE_TABS, TAB_FEATURE);
  return (
    <>
      <PageHead title="Prices" />
      <div className="head filters">
        <Switch
          label="Prices"
          value={tab}
          onChange={setTab}
          options={tabs.map((key) => ({ value: key, label: TAB_LABEL[key] }))}
        />
      </div>
      <FeaturePart needs={TAB_FEATURE[tab]}>
        {tab === 'fuel' ? <Prices /> : null}
        {tab === 'mart' ? <MartPrices /> : null}
        {tab === 'history' ? <History /> : null}
      </FeaturePart>
    </>
  );
}

/** Every fuel product's prices, or one mart item's. */
function Prices({ productId }: { productId?: string }) {
  const fetcher = useCallback(() => api.prices(productId), [productId]);
  const { data: loaded, act, message, loadFailed, reload } = useData(fetcher);
  const viewOnly = useViewOnly();
  const data = loaded && viewOnly ? { ...loaded, maySet: false } : loaded;
  const [ask, dialog] = useConfirm();
  const [returning, setReturning] = useState<ReturnTarget | null>(null);
  const returnToCompany = ({ label, scheduled, productId, unitId, stationId }: ReturnTarget) => {
    setReturning(null);
    void act(
      () =>
        api.returnToCompanyPrice({
          productId,
          unitId,
          stationId,
          scheduledIds: scheduled.map((price) => price.id),
        }),
      `${label} is on the company price.`,
    );
  };
  if (!data && loadFailed)
    return (
      <Card>
        <LoadError onRetry={reload}>{message?.text ?? 'The prices did not load.'}</LoadError>
      </Card>
    );
  return (
    <>
      <Outcome message={message} />
      {dialog}
      <div className="cards">
        <Card
          title={productId ? 'Prices' : 'Fuel prices'}
          sub="The price now, and the next change."
        >
          {data ? (
            <PriceTable current={data} onReturn={setReturning} />
          ) : (
            <Loading lines={3} label="Loading the prices" />
          )}
        </Card>
        {data ? (
          <ScheduledPrices
            current={data}
            onCancel={(id, label) =>
              void (async () => {
                // README section 8: cancel asks first, in the shared dialog, with today's words.
                if (await ask(cancelQuestion(label)))
                  await act(() => api.cancelPrice(id), 'Scheduled price cancelled.');
              })()
            }
          />
        ) : null}
        {data?.maySet && data.products.length > 0 ? (
          <SetPriceForm current={data} act={act} />
        ) : null}
      </div>
      {returning ? (
        <ReturnDialog
          target={returning}
          onConfirm={() => returnToCompany(returning)}
          onClose={() => setReturning(null)}
        />
      ) : null}
    </>
  );
}

/** SET-13: find the item, then its prices. */
function MartPrices() {
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<CatalogueRow[] | null>(null);
  const [item, setItem] = useState<CatalogueRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const search = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setItem(null);
    api.catalogue({ q: typed, categoryId: '', archived: false, offset: 0 }).then(
      (page) => setFound(page.items),
      (problem: unknown) => setError(problem instanceof Error ? problem.message : 'Not found.'),
    );
  };
  return (
    <div className="cards">
      {item ? (
        <Card
          title={item.name}
          sub={[item.brand, item.sku].filter(Boolean).join(' · ') || undefined}
          actions={
            <button type="button" className="btn alt" onClick={() => setItem(null)}>
              Choose another
            </button>
          }
        >
          <Prices key={item.id} productId={item.id} />
        </Card>
      ) : (
        <Card title="Mart prices" sub="Find the item, then choose it to see and set its prices.">
          <form onSubmit={search} className="filters item-filters">
            <label className="filter-field grow">
              <span>Find an item by name, brand, SKU or barcode</span>
              <input
                className="field"
                type="search"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
            </label>
            <button type="submit" className="btn alt">
              Search
            </button>
          </form>
          {error ? <p className="error-text">{error}</p> : null}
          {found ? (
            found.length === 0 ? (
              <p className="muted">No items match.</p>
            ) : (
              <ul className="mart-choices">
                {found.map((one) => (
                  <li key={one.id}>
                    <button type="button" className="btn alt" onClick={() => setItem(one)}>
                      {[one.name, one.brand, one.sku].filter(Boolean).join(' · ')}
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </Card>
      )}
    </div>
  );
}

// ---- SET-12

const PAGE = 100;

function History() {
  const [filters, setFilters] = useState<PriceHistoryFilters>({ kind: 'fuel', offset: 0 });
  const fetcher = useCallback(async () => {
    const [history, current] = await Promise.all([api.priceHistory(filters), api.prices()]);
    return { history, current };
  }, [filters]);
  const { data, fail, message, loadFailed, reload } = useData(fetcher);
  const offset = filters.offset ?? 0;
  const exportCsv = () =>
    api.priceHistoryCsv(filters).then((csv) => saveFile('price-history.csv', csv), fail);
  return (
    <Card title="Price history" sub="Every price set, ended or cancelled, newest first.">
      <div className="filters item-filters">
        <label className="filter-field">
          <span>Products</span>
          <select
            className="field"
            value={filters.productId ?? filters.kind ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              const which =
                value === ''
                  ? {}
                  : value === 'fuel' || value === 'mart'
                    ? { kind: value as 'fuel' | 'mart' }
                    : { productId: value };
              setFilters({ ...which, stationId: filters.stationId, offset: 0 });
            }}
          >
            <option value="">All</option>
            <option value="fuel">All fuel</option>
            <option value="mart">All mart items</option>
            {data?.current.products.map((product) => (
              <option key={product.id} value={product.id}>
                {product.name}
              </option>
            ))}
          </select>
        </label>
        <label className="filter-field">
          <span>Station</span>
          <select
            className="field"
            value={filters.stationId ?? ''}
            onChange={(event) =>
              setFilters({ ...filters, stationId: event.target.value || undefined, offset: 0 })
            }
          >
            <option value="">Company and all stations</option>
            {data?.current.stations.map((station) => (
              <option key={station.id} value={station.id}>
                {station.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn alt" onClick={() => void exportCsv()}>
          Export CSV
        </button>
      </div>
      {loadFailed ? null : <Outcome message={message} />}
      {data ? (
        <>
          <PriceHistoryTable changes={data.history.changes} />
          <div className="pager">
            <span className="muted">{data.history.total} in all</span>
            <button
              type="button"
              className="btn alt"
              disabled={offset === 0}
              onClick={() => setFilters({ ...filters, offset: Math.max(0, offset - PAGE) })}
            >
              Newer
            </button>
            <button
              type="button"
              className="btn alt"
              disabled={offset + data.history.changes.length >= data.history.total}
              onClick={() => setFilters({ ...filters, offset: offset + PAGE })}
            >
              Older
            </button>
          </div>
        </>
      ) : loadFailed ? (
        <LoadError onRetry={reload}>{message?.text ?? 'The price history did not load.'}</LoadError>
      ) : (
        <Loading lines={4} label="Loading the price history" />
      )}
    </Card>
  );
}
