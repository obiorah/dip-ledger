'use client';

import { PageHead } from '../../../components/PageHead';
import { useCallback, useState, type FormEvent } from 'react';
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
  PriceHistoryTable,
  PriceTable,
  ReturnDialog,
  ScheduledPrices,
  type ReturnTarget,
} from '../../../components/prices';
import { Outcome, saveFile, useData, type Act } from '../../../components/useData';

const TABS = [
  ['fuel', 'Fuel prices'],
  ['mart', 'Mart prices'],
  ['history', 'History'],
] as const;
type Tab = (typeof TABS)[number][0];

/** SET-10 to SET-13. */
export default function PricesPage() {
  const [tab, setTab] = useState<Tab>('fuel');
  return (
    <>
      <PageHead title="Prices" />
      <div className="tabs" role="tablist">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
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
  const { data, act, message } = useData(fetcher);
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
  return (
    <>
      <Outcome message={message} />
      {data ? (
        <>
          <PriceTable current={data} onReturn={setReturning} />
          <ScheduledPrices
            current={data}
            onCancel={(id, label) => {
              if (window.confirm(`Cancel this scheduled price? ${label}`))
                void act(() => api.cancelPrice(id), 'Scheduled price cancelled.');
            }}
          />
        </>
      ) : null}
      {returning ? (
        <ReturnDialog
          target={returning}
          onConfirm={() => returnToCompany(returning)}
          onClose={() => setReturning(null)}
        />
      ) : null}
      {data?.maySet && data.products.length > 0 ? <SetPriceForm current={data} act={act} /> : null}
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
    <>
      <h2>Set a price</h2>
      <form onSubmit={submit} className="stack">
        <label>
          Product
          <select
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
          <label>
            Sold as
            <select value={unitId} onChange={(event) => setUnitId(event.target.value)}>
              <option value="">{product.unit}</option>
              {product.packs.map((pack) => (
                <option key={pack.id} value={pack.id}>
                  {pack.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          Price in naira{product && !unitId ? `, per ${product.unit}` : ''}
          <input
            required
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
        <label>
          For
          <select
            value={scope}
            onChange={(event) => setScope(event.target.value as 'company' | 'stations')}
          >
            <option value="company">The company: every station without its own price</option>
            <option value="stations">Chosen stations</option>
          </select>
        </label>
        {scope === 'stations' ? (
          <fieldset>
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
        <label>
          Starts (Lagos time; leave empty for now)
          <input
            type="datetime-local"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
          />
        </label>
        {scope === 'stations' ? (
          <label>
            Ends (optional): then the company price applies
            <input
              type="datetime-local"
              value={until}
              onChange={(event) => setUntil(event.target.value)}
            />
          </label>
        ) : null}
        <button type="submit">Set price</button>
      </form>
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
    <>
      <form onSubmit={search} className="filters">
        <label>
          Find an item by name, brand, SKU or barcode
          <input value={typed} onChange={(event) => setTyped(event.target.value)} />
        </label>
        <button type="submit">Search</button>
      </form>
      {error ? <p className="error">{error}</p> : null}
      {item ? (
        <>
          <h2>
            {item.name}
            <button type="button" className="link" onClick={() => setItem(null)}>
              Choose another
            </button>
          </h2>
          <Prices key={item.id} productId={item.id} />
        </>
      ) : found ? (
        found.length === 0 ? (
          <p>No items match.</p>
        ) : (
          <ul className="choices">
            {found.map((one) => (
              <li key={one.id}>
                <button type="button" className="link" onClick={() => setItem(one)}>
                  {[one.name, one.brand, one.sku].filter(Boolean).join(' · ')}
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </>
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
  const { data, fail, message } = useData(fetcher);
  const offset = filters.offset ?? 0;
  const exportCsv = () =>
    api.priceHistoryCsv(filters).then((csv) => saveFile('price-history.csv', csv), fail);
  return (
    <>
      <div className="filters">
        <label>
          Products
          <select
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
        <label>
          Station
          <select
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
        <button type="button" onClick={() => void exportCsv()}>
          Export CSV
        </button>
      </div>
      <Outcome message={message} />
      {data ? (
        <>
          <PriceHistoryTable changes={data.history.changes} />
          <div className="row">
            <span>{data.history.total} in all</span>
            <button
              type="button"
              className="link"
              disabled={offset === 0}
              onClick={() => setFilters({ ...filters, offset: Math.max(0, offset - PAGE) })}
            >
              Newer
            </button>
            <button
              type="button"
              className="link"
              disabled={offset + data.history.changes.length >= data.history.total}
              onClick={() => setFilters({ ...filters, offset: offset + PAGE })}
            >
              Older
            </button>
          </div>
        </>
      ) : null}
    </>
  );
}
