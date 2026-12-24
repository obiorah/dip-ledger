'use client';

import { PageHead } from '../../../components/PageHead';
import { useCallback, useState, type FormEvent } from 'react';
import { FUEL_UNITS, MAX_CUSTOM_FIELDS } from '@dip-ledger/domain';
import type { CatalogueOptions, ImportCheck, Item, Named } from '../../../lib/setup';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { FuelProductTable, ImportResult, ItemTable } from '../../../components/catalogue';
import { ItemForm } from '../../../components/ItemForm';
import { Outcome, saveFile, useData, type Act } from '../../../components/useData';

const TABS = [
  ['items', 'Mart items'],
  ['fuel', 'Fuel products'],
  ['lists', 'Categories and custom fields'],
  ['import', 'Import'],
] as const;
type Tab = (typeof TABS)[number][0];

/** SET-02, SET-07 to SET-09: fuel products and the mart catalogue. */
export default function ProductsPage() {
  const [tab, setTab] = useState<Tab>('items');
  return (
    <>
      <PageHead title="Products" />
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
      {tab === 'items' ? <Items /> : null}
      {tab === 'fuel' ? <Fuel /> : null}
      {tab === 'lists' ? <Lists /> : null}
      {tab === 'import' ? <Import /> : null}
    </>
  );
}

// ---- SET-07

const PAGE = 50;

function Items() {
  const { stations } = useOffice();
  const [query, setQuery] = useState({ q: '', categoryId: '', archived: false, offset: 0 });
  const [typed, setTyped] = useState('');
  const [selected, setSelected] = useState<Item | 'new' | null>(null);
  const fetcher = useCallback(async () => {
    const [page, options] = await Promise.all([api.catalogue(query), api.catalogueOptions()]);
    return { page, options };
  }, [query]);
  const { data, act, fail, message } = useData(fetcher);
  const open = (id: string) => api.catalogueItem(id).then(setSelected, fail);

  if (!data) return <Outcome message={message} />;
  const { page, options } = data;
  return (
    <>
      <Outcome message={message} />
      <form
        className="filters"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery({ ...query, q: typed, offset: 0 });
        }}
      >
        <label>
          Name, brand, SKU or barcode
          <input value={typed} onChange={(event) => setTyped(event.target.value)} />
        </label>
        <label>
          Category
          <select
            value={query.categoryId}
            onChange={(event) => setQuery({ ...query, categoryId: event.target.value, offset: 0 })}
          >
            <option value="">All</option>
            {options.categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Show
          <select
            value={String(query.archived)}
            onChange={(event) =>
              setQuery({ ...query, archived: event.target.value === 'true', offset: 0 })
            }
          >
            <option value="false">Active</option>
            <option value="true">Archived</option>
          </select>
        </label>
        <button type="submit">Search</button>
        {page.mayEdit ? (
          <button type="button" className="link" onClick={() => setSelected('new')}>
            Add an item
          </button>
        ) : null}
      </form>

      {selected ? (
        <section
          key={selected === 'new' ? 'new' : selected.id}
          className="panel"
          aria-label={selected === 'new' ? 'New item' : selected.name}
        >
          <h2>
            {selected === 'new' ? 'New item' : selected.name}
            <button type="button" className="link" onClick={() => setSelected(null)}>
              Close
            </button>
          </h2>
          {selected === 'new' ? (
            <ItemForm
              options={options}
              stations={stations}
              onSubmit={(input) =>
                void act(() => api.createItem(input), 'Item added.').then(
                  (ok) => ok && setSelected(null),
                )
              }
            />
          ) : (
            <>
              <ItemForm
                item={selected}
                options={options}
                stations={stations}
                readOnly={!selected.mayEdit}
                onSubmit={(input) => {
                  // The base unit can't change, so the API doesn't take it.
                  const { unit, ...changes } = input;
                  void unit;
                  void act(() => api.updateItem(selected.id, changes), 'Item saved.');
                }}
              />
              {selected.mayEdit ? (
                <button
                  type="button"
                  className={selected.archived ? undefined : 'danger'}
                  onClick={() =>
                    void act(
                      () => api.updateItem(selected.id, { archived: !selected.archived }),
                      selected.archived ? 'Item is active again.' : 'Item archived.',
                    ).then((ok) => ok && setSelected(null))
                  }
                >
                  {selected.archived ? 'Use this item again' : 'Archive this item'}
                </button>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      <ItemTable
        items={page.items}
        selectedId={selected && selected !== 'new' ? selected.id : null}
        onSelect={(id) => void open(id)}
      />
      <div className="row">
        <span>
          {page.total === 0
            ? 'No items'
            : `${query.offset + 1} to ${query.offset + page.items.length} of ${page.total}`}
        </span>
        <button
          type="button"
          className="link"
          disabled={query.offset === 0}
          onClick={() => setQuery({ ...query, offset: Math.max(0, query.offset - PAGE) })}
        >
          Previous
        </button>
        <button
          type="button"
          className="link"
          disabled={query.offset + page.items.length >= page.total}
          onClick={() => setQuery({ ...query, offset: query.offset + PAGE })}
        >
          Next
        </button>
      </div>
    </>
  );
}

// ---- SET-02

function Fuel() {
  const { data, act, message } = useData(api.fuelProducts);
  const [name, setName] = useState('');
  const [unit, setUnit] = useState<string>(FUEL_UNITS[0]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(() => api.createFuelProduct({ name, unit }), 'Product added.').then(
      (ok) => ok && setName(''),
    );
  };
  return (
    <>
      <Outcome message={message} />
      {data ? (
        <FuelProductTable
          products={data.products}
          onRename={
            data.mayEdit
              ? (product) => {
                  const next = window.prompt('New name', product.name)?.trim();
                  if (next)
                    void act(() => api.updateFuelProduct(product.id, { name: next }), 'Renamed.');
                }
              : undefined
          }
          onToggle={
            data.mayEdit
              ? (product) =>
                  void act(
                    () => api.updateFuelProduct(product.id, { archived: !product.archived }),
                    product.archived ? 'Product activated.' : 'Product deactivated.',
                  )
              : undefined
          }
        />
      ) : null}
      {data?.mayEdit ? (
        <form onSubmit={submit} className="filters">
          <label>
            Add a product
            <input
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            Sold by the
            <select value={unit} onChange={(event) => setUnit(event.target.value)}>
              {FUEL_UNITS.map((one) => (
                <option key={one}>{one}</option>
              ))}
            </select>
          </label>
          <button type="submit">Add</button>
        </form>
      ) : null}
    </>
  );
}

// ---- SET-07, SET-09

function Lists() {
  const { data, act, message } = useData(api.catalogueOptions);
  if (!data) return <Outcome message={message} />;
  return (
    <>
      <Outcome message={message} />
      {data.mayEdit ? <StarterCategories options={data} act={act} /> : null}
      <h2>Categories</h2>
      <NamedList
        rows={data.categories}
        mayEdit={data.mayEdit}
        onAdd={(name) => act(() => api.createCategory(name), 'Category added.')}
        onUpdate={(id, input) => act(() => api.updateCategory(id, input), 'Category saved.')}
      />
      <h2>Custom fields</h2>
      <p className="muted">Up to {MAX_CUSTOM_FIELDS} fields of your own on every item.</p>
      <NamedList
        rows={data.customFields}
        mayEdit={data.mayEdit}
        onAdd={(name) => act(() => api.createCustomField(name), 'Custom field added.')}
        onUpdate={(id, input) => act(() => api.updateCustomField(id, input), 'Custom field saved.')}
      />
    </>
  );
}

function StarterCategories({ options, act }: { options: CatalogueOptions; act: Act }) {
  const offered = options.starterCategories.filter((starter) => !starter.loaded);
  if (offered.length === 0) return null;
  return (
    <section className="panel" aria-label="Starter categories">
      <p>Start with ready-made categories. You can rename or archive them later.</p>
      {offered.map((starter) => (
        <button
          key={starter.key}
          type="button"
          className="link"
          onClick={() =>
            void act(() => api.loadStarterCategories([starter.key]), `${starter.name} added.`)
          }
        >
          Add {starter.name}
        </button>
      ))}
    </section>
  );
}

function NamedList({
  rows,
  mayEdit,
  onAdd,
  onUpdate,
}: {
  rows: Named[];
  mayEdit: boolean;
  onAdd: (name: string) => Promise<boolean>;
  onUpdate: (id: string, input: { name?: string; archived?: boolean }) => Promise<boolean>;
}) {
  const [name, setName] = useState('');
  return (
    <>
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            {row.name}
            {row.archived ? ' (archived)' : ''}
            {mayEdit ? (
              <>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    const next = window.prompt('New name', row.name)?.trim();
                    if (next) void onUpdate(row.id, { name: next });
                  }}
                >
                  Rename
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={() => void onUpdate(row.id, { archived: !row.archived })}
                >
                  {row.archived ? 'Use again' : 'Archive'}
                </button>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {mayEdit ? (
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault();
            void onAdd(name).then((ok) => ok && setName(''));
          }}
        >
          <input
            aria-label="Name"
            required
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit">Add</button>
        </form>
      ) : null}
    </>
  );
}

// ---- SET-08

function Import() {
  const { data, act, fail, message } = useData(api.catalogueOptions);
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<ImportCheck | null>(null);
  if (!data) return <Outcome message={message} />;
  if (!data.mayEdit) return <p>Only the owner or the accountant imports items.</p>;
  return (
    <>
      <Outcome message={message} />
      <ol>
        <li>
          <button
            type="button"
            className="link"
            onClick={() =>
              void api
                .importTemplate()
                .then((blob) => saveFile('dip-ledger-items.xlsx', blob), fail)
            }
          >
            Download the template
          </button>{' '}
          and fill in one row per item.
        </li>
        <li>Choose the file (Excel or CSV) and check it. Nothing is created yet.</li>
        <li>When there are no errors, confirm the import.</li>
      </ol>
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          if (!file) return;
          setCheck(null);
          void act(async () => setCheck(await api.checkImport(file)), 'File checked.');
        }}
      >
        <input
          type="file"
          aria-label="File to import"
          required
          accept=".xlsx,.csv"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setCheck(null);
          }}
        />
        <button type="submit">Check file</button>
      </form>
      {check && file ? (
        <ImportResult
          check={check}
          onConfirm={() =>
            void act(
              () => api.importItems(file),
              `${check.items} items imported${check.unpricedCount > 0 ? `, ${check.unpricedCount} without the price in the file` : ''}.`,
            ).then((ok) => ok && setCheck(null))
          }
        />
      ) : null}
    </>
  );
}
