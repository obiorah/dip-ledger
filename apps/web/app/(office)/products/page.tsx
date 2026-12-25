'use client';

import { PageHead } from '../../../components/PageHead';
import { Suspense, useCallback, useState, type FormEvent } from 'react';
import { FUEL_UNITS, MAX_CUSTOM_FIELDS } from '@dip-ledger/domain';
import type { CatalogueOptions, ImportCheck, Item, Named } from '../../../lib/setup';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { FuelProductTable, ImportResult, ItemTable } from '../../../components/catalogue';
import {
  archiveQuestion,
  deactivateQuestion,
  renameQuestion,
  useConfirm,
} from '../../../components/Confirm';
import { ItemForm } from '../../../components/ItemForm';
import { Card, Chip, Loading, LoadError, Switch } from '../../../components/ui';
import { Outcome, saveFile, useData, type Act } from '../../../components/useData';
import { useTabParam } from '../../../components/useTabParam';

const PRODUCT_TABS = ['items', 'fuel', 'lists', 'import'] as const;
type Tab = (typeof PRODUCT_TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  items: 'Mart items',
  fuel: 'Fuel products',
  lists: 'Categories and custom fields',
  import: 'Import',
};

/** SET-02, SET-07 to SET-09: fuel products and the mart catalogue. */
export default function ProductsPage() {
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Products" />
          <Card>
            <Loading lines={4} label="Loading the products" />
          </Card>
        </>
      }
    >
      <Products />
    </Suspense>
  );
}

function Products() {
  // README section 8: each tab has its own address, so Back goes to the tab before.
  const [tab, setTab] = useTabParam(PRODUCT_TABS);
  return (
    <>
      <PageHead title="Products" />
      <div className="head filters">
        <Switch
          label="Products"
          value={tab}
          onChange={setTab}
          options={PRODUCT_TABS.map((key) => ({ value: key, label: TAB_LABEL[key] }))}
        />
      </div>
      {tab === 'items' ? <Items /> : null}
      {tab === 'fuel' ? <Fuel /> : null}
      {tab === 'lists' ? <Lists /> : null}
      {tab === 'import' ? <Import /> : null}
    </>
  );
}

function Failed({
  message,
  onRetry,
  what,
}: {
  message: string | undefined;
  onRetry: () => void;
  what: string;
}) {
  return (
    <Card>
      <LoadError onRetry={onRetry}>{message ?? `${what} did not load.`}</LoadError>
    </Card>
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
  const { data, act, fail, message, loadFailed, reload } = useData(fetcher);
  const [ask, dialog] = useConfirm();
  const open = (id: string) => api.catalogueItem(id).then(setSelected, fail);

  if (!data)
    return loadFailed ? (
      <Failed message={message?.text} onRetry={reload} what="The items" />
    ) : (
      <>
        <Outcome message={message} />
        <Card>
          <Loading lines={5} label="Loading the items" />
        </Card>
      </>
    );
  const { page, options } = data;

  const archive = (item: Item) =>
    void (async () => {
      // W093: archiving an item asks first; using it again does not.
      if (!item.archived && !(await ask(archiveQuestion(item.name)))) return;
      const ok = await act(
        () => api.updateItem(item.id, { archived: !item.archived }),
        item.archived ? 'Item is active again.' : 'Item archived.',
      );
      if (ok) setSelected(null);
    })();

  return (
    <>
      <Outcome message={message} />
      {dialog}
      <div className="cards">
        {selected ? (
          <Card
            key={selected === 'new' ? 'new' : selected.id}
            className="change-card"
            focus
            title={
              selected === 'new' ? (
                'New item'
              ) : (
                <>
                  {selected.name} {selected.archived ? <Chip tone="plain">Archived</Chip> : null}
                </>
              )
            }
            sub={
              selected !== 'new' && !selected.mayEdit
                ? 'You can see this item. Only the owner or the accountant changes it.'
                : undefined
            }
            actions={
              <button type="button" className="btn alt" onClick={() => setSelected(null)}>
                Close
              </button>
            }
          >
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
                  <div className="archive-row">
                    <button
                      type="button"
                      className={selected.archived ? 'btn alt' : 'btn alt danger-text'}
                      onClick={() => archive(selected)}
                    >
                      {selected.archived ? 'Use this item again' : 'Archive this item'}
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </Card>
        ) : null}

        <Card
          title="Mart items"
          actions={
            page.mayEdit ? (
              <button type="button" className="btn" onClick={() => setSelected('new')}>
                Add an item
              </button>
            ) : null
          }
        >
          <form
            className="filters item-filters"
            onSubmit={(event) => {
              event.preventDefault();
              setQuery({ ...query, q: typed, offset: 0 });
            }}
          >
            <label className="filter-field grow">
              <span>Name, brand, SKU or barcode</span>
              <input
                className="field"
                type="search"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
            </label>
            <label className="filter-field">
              <span>Category</span>
              <select
                className="field"
                value={query.categoryId}
                onChange={(event) =>
                  setQuery({ ...query, categoryId: event.target.value, offset: 0 })
                }
              >
                <option value="">All</option>
                {options.categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              <span>Show</span>
              <select
                className="field"
                value={String(query.archived)}
                onChange={(event) =>
                  setQuery({ ...query, archived: event.target.value === 'true', offset: 0 })
                }
              >
                <option value="false">Active</option>
                <option value="true">Archived</option>
              </select>
            </label>
            <button type="submit" className="btn alt">
              Search
            </button>
          </form>

          <ItemTable
            items={page.items}
            selectedId={selected && selected !== 'new' ? selected.id : null}
            onSelect={(id) => void open(id)}
          />
          <div className="pager">
            <span className="muted">
              {page.total === 0
                ? 'No items'
                : `${query.offset + 1} to ${query.offset + page.items.length} of ${page.total}`}
            </span>
            <button
              type="button"
              className="btn alt"
              disabled={query.offset === 0}
              onClick={() => setQuery({ ...query, offset: Math.max(0, query.offset - PAGE) })}
            >
              Previous
            </button>
            <button
              type="button"
              className="btn alt"
              disabled={query.offset + page.items.length >= page.total}
              onClick={() => setQuery({ ...query, offset: query.offset + PAGE })}
            >
              Next
            </button>
          </div>
        </Card>
      </div>
    </>
  );
}

// ---- SET-02

function Fuel() {
  const { data, act, message, loadFailed, reload } = useData(api.fuelProducts);
  const [ask, dialog, askText] = useConfirm();
  const [name, setName] = useState('');
  const [unit, setUnit] = useState<string>(FUEL_UNITS[0]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(() => api.createFuelProduct({ name, unit }), 'Product added.').then(
      (ok) => ok && setName(''),
    );
  };
  if (!data && loadFailed)
    return <Failed message={message?.text} onRetry={reload} what="The fuel products" />;
  return (
    <>
      <Outcome message={message} />
      {dialog}
      <div className="cards">
        <Card title="Fuel products">
          {data ? (
            <FuelProductTable
              products={data.products}
              onRename={
                data.mayEdit
                  ? (product) =>
                      void (async () => {
                        const next = await askText(renameQuestion(product.name));
                        if (next && next !== product.name)
                          await act(
                            () => api.updateFuelProduct(product.id, { name: next }),
                            'Renamed.',
                          );
                      })()
                  : undefined
              }
              onToggle={
                data.mayEdit
                  ? (product) =>
                      void (async () => {
                        // README section 8: deactivating asks first; activating again does not.
                        if (!product.archived && !(await ask(deactivateQuestion(product.name))))
                          return;
                        await act(
                          () => api.updateFuelProduct(product.id, { archived: !product.archived }),
                          product.archived ? 'Product activated.' : 'Product deactivated.',
                        );
                      })()
                  : undefined
              }
            />
          ) : (
            <Loading lines={3} label="Loading the fuel products" />
          )}
        </Card>
        {data?.mayEdit ? (
          <Card title="Add a product">
            <form onSubmit={submit} className="setup-form">
              <label className="form-field">
                Name
                <input
                  className="field"
                  required
                  maxLength={80}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="form-field">
                Sold by the
                <select
                  className="field"
                  value={unit}
                  onChange={(event) => setUnit(event.target.value)}
                >
                  {FUEL_UNITS.map((one) => (
                    <option key={one}>{one}</option>
                  ))}
                </select>
              </label>
              <div className="form-row">
                <button type="submit" className="btn">
                  Add
                </button>
              </div>
            </form>
          </Card>
        ) : null}
      </div>
    </>
  );
}

// ---- SET-07, SET-09

function Lists() {
  const { data, act, message, loadFailed, reload } = useData(api.catalogueOptions);
  if (!data)
    return loadFailed ? (
      <Failed message={message?.text} onRetry={reload} what="The categories" />
    ) : (
      <Card>
        <Loading lines={4} label="Loading the categories" />
      </Card>
    );
  return (
    <>
      <Outcome message={message} />
      <div className="cards">
        <Card title="Categories">
          {data.mayEdit ? <StarterCategories options={data} act={act} /> : null}
          <NamedList
            what="category"
            rows={data.categories}
            mayEdit={data.mayEdit}
            empty="No categories yet."
            onAdd={(name) => act(() => api.createCategory(name), 'Category added.')}
            onUpdate={(id, input) => act(() => api.updateCategory(id, input), 'Category saved.')}
          />
        </Card>
        <Card
          title="Custom fields"
          sub={`Up to ${MAX_CUSTOM_FIELDS} fields of your own on every item.`}
        >
          <NamedList
            what="custom field"
            rows={data.customFields}
            mayEdit={data.mayEdit}
            empty="No custom fields yet."
            onAdd={(name) => act(() => api.createCustomField(name), 'Custom field added.')}
            onUpdate={(id, input) =>
              act(() => api.updateCustomField(id, input), 'Custom field saved.')
            }
          />
        </Card>
      </div>
    </>
  );
}

function StarterCategories({ options, act }: { options: CatalogueOptions; act: Act }) {
  const offered = options.starterCategories.filter((starter) => !starter.loaded);
  if (offered.length === 0) return null;
  return (
    <div className="starters" role="group" aria-label="Starter categories">
      <p>Start with ready-made categories. You can rename or archive them later.</p>
      <div className="row-actions">
        {offered.map((starter) => (
          <button
            key={starter.key}
            type="button"
            className="btn alt"
            onClick={() =>
              void act(() => api.loadStarterCategories([starter.key]), `${starter.name} added.`)
            }
          >
            Add {starter.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function NamedList({
  what,
  rows,
  mayEdit,
  empty,
  onAdd,
  onUpdate,
}: {
  /** "category" or "custom field", for the question and the buttons' names. */
  what: string;
  rows: Named[];
  mayEdit: boolean;
  empty: string;
  onAdd: (name: string) => Promise<boolean>;
  onUpdate: (id: string, input: { name?: string; archived?: boolean }) => Promise<boolean>;
}) {
  const [name, setName] = useState('');
  const [ask, dialog, askText] = useConfirm();
  const toggle = async (row: Named) => {
    // README section 8: archiving asks first; using it again does not.
    if (!row.archived && !(await ask(archiveQuestion(`${what} ${row.name}`)))) return;
    await onUpdate(row.id, { archived: !row.archived });
  };
  return (
    <>
      {dialog}
      {rows.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul className="named-list">
          {rows.map((row) => (
            <li key={row.id}>
              <span>
                {row.name} {row.archived ? <Chip tone="plain">Archived</Chip> : null}
              </span>
              {mayEdit ? (
                <span className="row-actions">
                  <button
                    type="button"
                    className="btn alt"
                    aria-label={`Rename ${what} ${row.name}`}
                    onClick={() =>
                      void (async () => {
                        const next = await askText(renameQuestion(row.name, what));
                        if (next && next !== row.name) await onUpdate(row.id, { name: next });
                      })()
                    }
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className={row.archived ? 'btn alt' : 'btn alt danger-text'}
                    aria-label={`${row.archived ? 'Use again' : 'Archive'} ${what} ${row.name}`}
                    onClick={() => void toggle(row)}
                  >
                    {row.archived ? 'Use again' : 'Archive'}
                  </button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {mayEdit ? (
        <form
          className="form-row add-named"
          onSubmit={(event) => {
            event.preventDefault();
            void onAdd(name).then((ok) => ok && setName(''));
          }}
        >
          <input
            className="field grow"
            aria-label={`Name of the new ${what}`}
            required
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit" className="btn">
            Add
          </button>
        </form>
      ) : null}
    </>
  );
}

// ---- SET-08

function Import() {
  const { data, act, fail, message, loadFailed, reload } = useData(api.catalogueOptions);
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<ImportCheck | null>(null);
  if (!data)
    return loadFailed ? (
      <Failed message={message?.text} onRetry={reload} what="The import" />
    ) : (
      <Card>
        <Loading lines={3} label="Loading the import" />
      </Card>
    );
  if (!data.mayEdit)
    return (
      <Card title="Import">
        <p>Only the owner or the accountant imports items.</p>
      </Card>
    );
  return (
    <>
      <Outcome message={message} />
      <Card title="Import items" sub="From an Excel or CSV file, one row per item.">
        <ol className="counts">
          <li>
            <button
              type="button"
              className="btn alt"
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
          className="form-row import-file"
          onSubmit={(event) => {
            event.preventDefault();
            if (!file) return;
            setCheck(null);
            void act(async () => setCheck(await api.checkImport(file)), 'File checked.');
          }}
        >
          <input
            className="grow"
            type="file"
            aria-label="File to import"
            required
            accept=".xlsx,.csv"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setCheck(null);
            }}
          />
          <button type="submit" className="btn">
            Check file
          </button>
        </form>
        {check && file ? (
          <div className="import-result">
            <ImportResult
              check={check}
              onConfirm={() =>
                void act(
                  () => api.importItems(file),
                  `${check.items} items imported${check.unpricedCount > 0 ? `, ${check.unpricedCount} without the price in the file` : ''}.`,
                ).then((ok) => ok && setCheck(null))
              }
            />
          </div>
        ) : null}
      </Card>
    </>
  );
}
