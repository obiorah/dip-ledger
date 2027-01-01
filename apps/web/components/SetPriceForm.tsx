'use client';

import { useState, type FormEvent } from 'react';
import { parseNaira } from '@dip-ledger/domain';
import type { CurrentPrices, SetPrice } from '../lib/setup';
import { lagosInstant } from '../lib/time';
import { api } from './api-client';
import { Card } from './ui';
import type { Act } from './useData';

/** SET-10, SET-11, SET-13: one price for the company, or the same one at each chosen station. */
export function SetPriceForm({ current, act }: { current: CurrentPrices; act: Act }) {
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
