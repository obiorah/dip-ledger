'use client';

import { useState, type FormEvent } from 'react';
import type { StationDetails, StationInput } from '../lib/setup';

/** SET-01: a station's details. */
export function StationForm({
  station,
  submitLabel,
  onSubmit,
}: {
  station?: StationDetails;
  submitLabel: string;
  onSubmit: (input: StationInput) => void;
}) {
  const [form, setForm] = useState({
    name: station?.name ?? '',
    code: station?.code ?? '',
    address: station?.address ?? '',
    state: station?.state ?? '',
    lga: station?.lga ?? '',
    latitude: station?.gps?.latitude ?? '',
    longitude: station?.gps?.longitude ?? '',
    nmdpraLicenceNo: station?.nmdpraLicenceNo ?? '',
  });
  const field = (key: keyof typeof form, label: string, required: boolean, maxLength: number) => (
    <label>
      {label}
      <input
        value={form[key]}
        required={required}
        maxLength={maxLength}
        onChange={(event) => setForm({ ...form, [key]: event.target.value })}
      />
    </label>
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const { latitude, longitude, ...rest } = form;
    onSubmit({
      ...rest,
      // Both or neither: one alone is refused by the API with a clear message.
      gps: latitude.trim() || longitude.trim() ? { latitude, longitude } : null,
      nmdpraLicenceNo: form.nmdpraLicenceNo.trim() || null,
    });
  };
  return (
    <form onSubmit={submit} className="stack">
      {field('name', 'Name', true, 80)}
      {field('code', 'Code (short, e.g. IKJ; used in imports)', true, 10)}
      {field('address', 'Address', true, 500)}
      {field('state', 'State', true, 60)}
      {field('lga', 'LGA', true, 60)}
      {field('latitude', 'GPS latitude (optional)', false, 12)}
      {field('longitude', 'GPS longitude (optional)', false, 12)}
      {field('nmdpraLicenceNo', 'NMDPRA licence number (optional)', false, 60)}
      <button type="submit">{submitLabel}</button>
    </form>
  );
}
