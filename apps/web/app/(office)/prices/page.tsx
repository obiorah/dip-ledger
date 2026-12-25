'use client';

import { PageHead } from '../../../components/PageHead';
import { Suspense, useCallback, useState, type FormEvent } from 'react';
import { parseNaira } from '@dip-ledger/domain';
import type {
  CatalogueRow,
  CurrentPrices,
  PriceHistoryFilters,
  SetPrice,
} from '../../../lib/setup';
import { lagosInstant } from '../../../lib/time';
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
import { Card, Loading, LoadError, Switch } from '../../../components/ui';
import { Outcome, saveFile, useData, type Act } from '../../../components/useData';
import { useTabParam } from '../../../components/useTabParam';

const PRICE_TABS = ['fuel', 'mart', 'history'] as const;
type Tab = (typeof PRICE_TABS)[number];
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
  const [tab, setTab] = useTabParam(PRICE_TABS);
  return (
    <>
      <PageHead title="Prices" />
      <div className="head filters">
        <Switch
          label="Prices"
          value={tab}
          onChange={setTab}
          options={PRICE_TABS.map((key) => ({ value: key, label: TAB_LABEL[key] }))}
        />
      </div>
      {tab === 'fuel' ? <Prices /> : null}
      {tab === 'mart' ? <MartPrices /> : null}
      {tab === 'history' ? <History /> : null}
    </>
  );
}

/** Every fuel product's prices, or one mart item's. */
function Prices({ productId }: { productId?: string }) {
  const fetcher = useCallback(() => api.prices(productId), [productId]);
  const { data, act, message, loadFailed, reload } = useData(fetcher);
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

/** SET-10, SET-11, SET-13: one price for the company, or the same one at each chosen station. */
function SetPriceForm({ current, act }: { current: CurrentPrices; act: Act }) {
  const only = current.products.length === 1 ? current.products[0]!.id : '';
  const [productId, setProductId] = useState(only);
  const [unitId, setUnitId] = useState('');
  const [amount, setAmount] = useState('');
  const [scope, setScope] = useState<'company' | 'stations'>('company');
  const [chosen, setChosen] = useState<string[]>([]);
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const product = current.products.find((one) => one.id === productId);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => {
      const kobo = parseNaira(amount.trim());
      if (kobo === null || kobo <= 0n) throw new Error('Enter the price in naira, e.g. 950.50.');
      if (scope === 'stations' && chosen.length === 0)
        throw new Error('Choose at least one station.');
      const input: SetPrice = {
        productId,
        unitId: unitId || null,
        stationIds: scope === 'company' ? null : chosen,
        priceKobo: kobo.toString(),
        ...(from ? { effectiveAt: lagosInstant(from) } : {}),
        ...(scope === 'stations' && until ? { endsAt: lagosInstant(until) } : {}),
      };
      await api.setPrice(input);
    }, 'Price set.').then((ok) => ok && setAmount(''));
  };

  return (
    <Card title="Set a price">
      <form onSubmit={submit} className="setup-form">
        <label className="form-field">
          Product
          <select
            className="field"
            required
            value={productId}
            onChange={(event) => {
              setProductId(event.target.value);
              setUnitId('');
            }}
          >
            <option value="">Choose a product…</option>
            {current.products.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        </label>
        {product && product.packs.length > 0 ? (
          <label className="form-field">
            Sold as
            <select
              className="field"
              value={unitId}
              onChange={(event) => setUnitId(event.target.value)}
            >
              <option value="">{product.unit}</option>
              {product.packs.map((pack) => (
                <option key={pack.id} value={pack.id}>
                  {pack.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="form-field">
          Price in naira{product && !unitId ? `, per ${product.unit}` : ''}
          <input
            className="field"
            required
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
        <label className="form-field">
          For
          <select
            className="field"
            value={scope}
            onChange={(event) => setScope(event.target.value as 'company' | 'stations')}
          >
            <option value="company">The company: every station without its own price</option>
            <option value="stations">Chosen stations</option>
          </select>
        </label>
        {scope === 'stations' ? (
          <fieldset className="station-checks">
            <legend>Stations</legend>
            <label className="check">
              <input
                type="checkbox"
                checked={chosen.length === current.stations.length}
                onChange={(event) =>
                  setChosen(event.target.checked ? current.stations.map((one) => one.id) : [])
                }
              />
              All stations
            </label>
            {current.stations.map((station) => (
              <label key={station.id} className="check">
                <input
                  type="checkbox"
                  checked={chosen.includes(station.id)}
                  onChange={(event) =>
                    setChosen(
                      event.target.checked
                        ? [...chosen, station.id]
                        : chosen.filter((id) => id !== station.id),
                    )
                  }
                />
                {station.name}
              </label>
            ))}
          </fieldset>
        ) : null}
        <label className="form-field">
          Starts (Lagos time; leave empty for now)
          <input
            className="field"
            type="datetime-local"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
          />
        </label>
        {scope === 'stations' ? (
          <label className="form-field">
            Ends (optional): then the company price applies
            <input
              className="field"
              type="datetime-local"
              value={until}
              onChange={(event) => setUntil(event.target.value)}
            />
          </label>
        ) : null}
        <div className="form-row">
          <button type="submit" className="btn">
            Set price
          </button>
        </div>
      </form>
    </Card>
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
