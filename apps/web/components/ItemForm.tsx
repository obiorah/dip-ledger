'use client';

import { useState, type FormEvent } from 'react';
import {
  VAT_STATUSES,
  VAT_STATUS_NAMES,
  type ItemVariant,
  type VatStatus,
} from '@dip-ledger/domain';
import type { Station } from '../lib/api';
import {
  listOf,
  quantity,
  toMilli,
  type CatalogueOptions,
  type Item,
  type ItemInput,
} from '../lib/setup';
import { errorText } from './useData';

const NO_VARIANT: ItemVariant = { size: null, grade: null, colour: null };

/** SET-07: one mart item, with its barcodes, packs, variants, reorder levels and custom fields. */
export function ItemForm({
  item,
  options,
  stations,
  readOnly = false,
  onSubmit,
}: {
  item?: Item;
  options: CatalogueOptions;
  stations: Station[];
  readOnly?: boolean;
  onSubmit: (input: ItemInput) => void;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [unit, setUnit] = useState(item?.unit ?? 'piece');
  const [categoryId, setCategoryId] = useState(item?.categoryId ?? '');
  const [brand, setBrand] = useState(item?.brand ?? '');
  const [sku, setSku] = useState(item?.sku ?? '');
  const [barcodes, setBarcodes] = useState((item?.barcodes ?? []).join('\n'));
  const [packs, setPacks] = useState(
    (item?.packs ?? []).map((pack) => ({ name: pack.name, factor: quantity(pack.factorMilli) })),
  );
  const [variants, setVariants] = useState<ItemVariant[]>(item?.variants ?? []);
  const [vatStatus, setVatStatus] = useState<VatStatus>(item?.vatStatus ?? 'standard');
  const [trackExpiry, setTrackExpiry] = useState(item?.trackExpiry ?? false);
  const [levels, setLevels] = useState<Record<string, string>>(
    Object.fromEntries(
      (item?.reorderLevels ?? []).map((level) => [level.stationId, quantity(level.levelMilli)]),
    ),
  );
  const [custom, setCustom] = useState<Record<string, string>>(item?.customFields ?? {});
  const [error, setError] = useState<string | null>(null);

  const categories = options.categories.filter(
    (category) => !category.archived || category.id === item?.categoryId,
  );
  const fields = options.customFields.filter((field) => !field.archived);
  // SET-09: a starter category suggests its usual grades and sizes; others can be typed.
  const starterKey = options.categories.find((one) => one.id === categoryId)?.starterKey;
  const starter = options.starterCategories.find((one) => one.key === starterKey);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      onSubmit({
        name,
        unit,
        categoryId: categoryId || null,
        brand: brand.trim() || null,
        sku: sku.trim() || null,
        barcodes: listOf(barcodes),
        packs: packs
          .filter((pack) => pack.name.trim() || pack.factor.trim())
          .map((pack) => ({
            name: pack.name,
            factorMilli: toMilli(pack.factor, `Pack ${pack.name}`),
          })),
        variants: variants.filter((one) => one.size || one.grade || one.colour),
        vatStatus,
        trackExpiry,
        reorderLevels: Object.entries(levels)
          .filter(([, level]) => level.trim())
          .map(([stationId, level]) => ({
            stationId,
            levelMilli: toMilli(level, 'Reorder level'),
          })),
        customFields: Object.fromEntries(
          Object.entries(custom).filter(([, value]) => value.trim()),
        ),
      });
    } catch (problem) {
      setError(errorText(problem));
    }
  };

  return (
    <form onSubmit={submit}>
      <fieldset disabled={readOnly} style={{ border: 'none', padding: 0 }} className="stack">
        <label>
          Name
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Category
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">No category</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Brand
          <input maxLength={120} value={brand} onChange={(e) => setBrand(e.target.value)} />
        </label>
        <label>
          SKU
          <input maxLength={60} value={sku} onChange={(e) => setSku(e.target.value)} />
        </label>
        <label>
          Barcodes, one per line
          <textarea rows={2} value={barcodes} onChange={(e) => setBarcodes(e.target.value)} />
        </label>
        <label>
          Base unit{item ? ' (can’t change: stock is kept in it)' : ', e.g. piece, litre, can'}
          <input
            required
            maxLength={40}
            disabled={item !== undefined}
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
          />
        </label>
        <label>
          VAT
          <select value={vatStatus} onChange={(e) => setVatStatus(e.target.value as VatStatus)}>
            {VAT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {VAT_STATUS_NAMES[status]}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={trackExpiry}
            onChange={(e) => setTrackExpiry(e.target.checked)}
          />
          Track expiry dates
        </label>

        <h3>Pack units</h3>
        {packs.map((pack, i) => {
          const change = (next: Partial<typeof pack>) =>
            setPacks(packs.map((one, j) => (i === j ? { ...one, ...next } : one)));
          return (
            <div className="row" key={i}>
              <input
                aria-label="Pack name"
                placeholder="Pack, e.g. Carton"
                value={pack.name}
                onChange={(e) => change({ name: e.target.value })}
              />
              <input
                aria-label={`${unit} in a pack`}
                placeholder={`How many ${unit}`}
                value={pack.factor}
                onChange={(e) => change({ factor: e.target.value })}
              />
              <RemoveButton onClick={() => setPacks(packs.filter((_, j) => i !== j))} />
            </div>
          );
        })}
        <AddButton
          label="Add a pack unit"
          onClick={() => setPacks([...packs, { name: '', factor: '' }])}
        />

        <h3>Variants</h3>
        {variants.map((variant, i) => {
          const part = (key: keyof ItemVariant, label: string, list?: string) => (
            <input
              aria-label={label}
              placeholder={label}
              list={list}
              maxLength={40}
              size={10}
              value={variant[key] ?? ''}
              onChange={(e) =>
                setVariants(
                  variants.map((one, j) =>
                    i === j
                      ? { ...one, [key]: e.target.value.trim() ? e.target.value : null }
                      : one,
                  ),
                )
              }
            />
          );
          return (
            <div className="row" key={i}>
              {part('size', 'Size', 'item-sizes')}
              {part('grade', 'Grade', 'item-grades')}
              {part('colour', 'Colour')}
              <RemoveButton onClick={() => setVariants(variants.filter((_, j) => i !== j))} />
            </div>
          );
        })}
        <Suggestions id="item-sizes" values={starter?.sizes ?? []} />
        <Suggestions id="item-grades" values={starter?.grades ?? []} />
        <AddButton label="Add a variant" onClick={() => setVariants([...variants, NO_VARIANT])} />

        <h3>Reorder level at each station</h3>
        {stations.map((station) => (
          <label key={station.id}>
            {station.name} ({unit})
            <input
              value={levels[station.id] ?? ''}
              onChange={(e) => setLevels({ ...levels, [station.id]: e.target.value })}
            />
          </label>
        ))}

        {fields.length > 0 ? <h3>Custom fields</h3> : null}
        {fields.map((field) => (
          <label key={field.id}>
            {field.name}
            <input
              maxLength={200}
              value={custom[field.id] ?? ''}
              onChange={(e) => setCustom({ ...custom, [field.id]: e.target.value })}
            />
          </label>
        ))}
        {error ? <p className="error">{error}</p> : null}
        {readOnly ? null : <button type="submit">{item ? 'Save item' : 'Add item'}</button>}
      </fieldset>
    </form>
  );
}

function Suggestions({ id, values }: { id: string; values: readonly string[] }) {
  return (
    <datalist id={id}>
      {values.map((value) => (
        <option key={value} value={value} />
      ))}
    </datalist>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="link" onClick={onClick}>
      {label}
    </button>
  );
}

function RemoveButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="link" onClick={onClick}>
      Remove
    </button>
  );
}
