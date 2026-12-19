// SET-02, SET-07, SET-08: the presentational parts of products and the catalogue.
import { VAT_STATUS_NAMES } from '@dip-ledger/domain';
import { naira, type CatalogueRow, type FuelProduct, type ImportCheck } from '../lib/setup';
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
  return (
    <table>
      <thead>
        <tr>
          <th>Product</th>
          <th>Sold by the</th>
          <th>Status</th>
          {onToggle ? <th /> : null}
        </tr>
      </thead>
      <tbody>
        {products.map((product) => (
          <tr key={product.id}>
            <td>{product.name}</td>
            <td>{product.unit}</td>
            <td>{product.archived ? 'Not active' : 'Active'}</td>
            {onToggle && onRename ? (
              <td>
                <button type="button" className="link" onClick={() => onRename(product)}>
                  Rename
                </button>
                <button type="button" className="link" onClick={() => onToggle(product)}>
                  {product.archived ? 'Activate' : 'Deactivate'}
                </button>
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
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
  if (items.length === 0) return <p>No items match.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Item</th>
          <th>Brand</th>
          <th>Category</th>
          <th>SKU</th>
          <th>Base unit</th>
          <th>VAT</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <tr key={item.id} className={item.id === selectedId ? 'selected' : undefined}>
            <td>{item.name}</td>
            <td>{item.brand ?? ''}</td>
            <td>{item.categoryName ?? ''}</td>
            <td>{item.sku ?? ''}</td>
            <td>{item.unit}</td>
            <td>{VAT_STATUS_NAMES[item.vatStatus]}</td>
            <td>
              <button type="button" className="link" onClick={() => onSelect(item.id)}>
                Open
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** SET-08: nothing is created while there are errors; a clean file waits for the person to confirm. */
export function ImportResult({ check, onConfirm }: { check: ImportCheck; onConfirm: () => void }) {
  if (check.problemCount > 0)
    return (
      <>
        <p className="error">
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
      <p className="ok">No errors. {check.items} items are ready to import.</p>
      <ul>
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
          <p className="error">
            {check.unpricedCount} {check.unpricedCount === 1 ? 'item' : 'items'} will be imported
            without a price, because you can’t set prices. Ask the owner to set them.
          </p>
          <ProblemTable problems={check.unpriced} />
        </>
      ) : null}
      <button type="button" onClick={onConfirm}>
        Import {check.items} items
      </button>
    </>
  );
}
