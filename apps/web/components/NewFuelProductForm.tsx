'use client';

import { useState, type FormEvent } from 'react';
import { FUEL_UNITS } from '@dip-ledger/domain';
import { api } from './api-client';
import type { Act } from './useData';

/** SET-02: a fuel product beside the ones every business starts with. */
export function NewFuelProductForm({ act }: { act: Act }) {
  const [name, setName] = useState('');
  const [unit, setUnit] = useState<string>(FUEL_UNITS[0]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(() => api.createFuelProduct({ name, unit }), 'Product added.').then(
      (ok) => ok && setName(''),
    );
  };
  return (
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
        <select className="field" value={unit} onChange={(event) => setUnit(event.target.value)}>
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
  );
}
