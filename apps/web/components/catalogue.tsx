// SET-02, SET-07, SET-08: the presentational parts of products and the catalogue.
import { VAT_STATUS_NAMES } from '@dip-ledger/domain';
import { naira, type CatalogueRow, type FuelProduct, type ImportCheck } from '../lib/setup';
import { Chip, DataTable, type Column } from './ui';
import { ProblemTable } from './useData';

export function FuelProductTable({
  products,
  onToggle,
  onRename,
}: {
  products: FuelProduct[];
  onToggle?: (product: FuelProduct) => void;
  onRename?: (product: FuelProduct) => void;
}) {
  const columns: Column<FuelProduct>[] = [
    { label: 'Product', title: true, cell: (product) => product.name },
    { label: 'Sold by the', cell: (product) => product.unit },
    {
      label: 'Status',
      cell: (product) => (product.archived ? <Chip tone="plain">Not active</Chip> : 'Active'),
    },
  ];
  if (onToggle && onRename)
    columns.push({
      label: 'Change',
      action: true,
      cell: (product) => (
        <div className="row-actions">
          <button
            type="button"
            className="btn alt"
            aria-label={`Rename ${product.name}`}
            onClick={() => onRename(product)}
          >
            Rename
          </button>
          <button
            type="button"
            className={product.archived ? 'btn alt' : 'btn alt danger-text'}
            aria-label={`${product.archived ? 'Activate' : 'Deactivate'} ${product.name}`}
            onClick={() => onToggle(product)}
          >
            {product.archived ? 'Activate' : 'Deactivate'}
          </button>
        </div>
      ),
    });
  return (
    <DataTable
      columns={columns}
      rows={products}
      rowKey={(product) => product.id}
      caption="Fuel products"
      empty="No fuel products yet. Add the first one below."
    />
  );
}

export function ItemTable({
  items,
  selectedId,
  onSelect,
}: {
  items: CatalogueRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const columns: Column<CatalogueRow>[] = [
    { label: 'Item', title: true, cell: (item) => item.name },
    { label: 'Brand', cell: (item) => item.brand ?? '' },
    { label: 'Category', cell: (item) => item.categoryName ?? '' },
    { label: 'SKU', cell: (item) => item.sku ?? '' },
    { label: 'Base unit', cell: (item) => item.unit },
    { label: 'VAT', cell: (item) => VAT_STATUS_NAMES[item.vatStatus] },
    {
      label: 'Open',
      action: true,
      cell: (item) => (
        <button
          type="button"
          className="btn alt"
          aria-label={`Open ${item.name}`}
          aria-expanded={item.id === selectedId}
          onClick={() => onSelect(item.id)}
        >
          Open
        </button>
      ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={items}
      rowKey={(item) => item.id}
      caption="Mart items"
      empty="No items match."
      selected={(item) => item.id === selectedId}
    />
  );
}

/** SET-08: nothing is created while there are errors; a clean file waits for the person to confirm. */
export function ImportResult({ check, onConfirm }: { check: ImportCheck; onConfirm: () => void }) {
  if (check.problemCount > 0)
    return (
      <>
        <p className="error-text">
          {check.problemCount} {check.problemCount === 1 ? 'error' : 'errors'}. Nothing was
          imported. Fix the file and check it again.
          {check.problems.length < check.problemCount
            ? ` The first ${check.problems.length} are below.`
            : ''}
        </p>
        <ProblemTable problems={check.problems} />
      </>
    );
  return (
    <>
      <p>No errors. {check.items} items are ready to import.</p>
      <ul className="import-preview">
        {check.preview.map((item, i) => (
          <li key={i}>
            {[
              item.name,
              item.brand,
              item.category,
              item.unit,
              item.priceKobo && naira(item.priceKobo),
            ]
              .filter(Boolean)
              .join(' · ')}
          </li>
        ))}
        {check.items > check.preview.length ? (
          <li>and {check.items - check.preview.length} more</li>
        ) : null}
      </ul>
      {check.unpricedCount > 0 ? (
        <>
          <p className="error-text">
            {check.unpricedCount} {check.unpricedCount === 1 ? 'item' : 'items'} will be imported
            without a price, because you can’t set prices. Ask the owner to set them.
          </p>
          <ProblemTable problems={check.unpriced} />
        </>
      ) : null}
      <button type="button" className="btn" onClick={onConfirm}>
        Import {check.items} items
      </button>
    </>
  );
}
