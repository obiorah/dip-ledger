'use client';

import { useState, type FormEvent } from 'react';
import type { RecordingMode, StationDetails, StationInput } from '../lib/setup';

/** SET-01, BR-SHF-11: a station's details and how it records sales. */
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
  const [recordingMode, setRecordingMode] = useState<RecordingMode>(
    station?.recordingMode ?? 'per_transaction',
  );
  const field = (key: keyof typeof form, label: string, required: boolean, maxLength: number) => (
    <label className="form-field">
      {label}
      <input
        className="field"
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
      recordingMode,
    });
  };
  return (
    <form onSubmit={submit} className="setup-form">
      {field('name', 'Name', true, 80)}
      {field('code', 'Code (short, e.g. IKJ; used in imports)', true, 10)}
      {field('address', 'Address', true, 500)}
      {field('state', 'State', true, 60)}
      {field('lga', 'LGA', true, 60)}
      {field('latitude', 'GPS latitude (optional)', false, 12)}
      {field('longitude', 'GPS longitude (optional)', false, 12)}
      {field('nmdpraLicenceNo', 'NMDPRA licence number (optional)', false, 60)}
      <label className="form-field">
        How sales are recorded
        <select
          className="field"
          value={recordingMode}
          onChange={(event) => setRecordingMode(event.target.value as RecordingMode)}
        >
          <option value="per_transaction">Each sale, as it happens</option>
          <option value="totals">Totals only, when the shift closes</option>
        </select>
        <span className="muted sm">A change applies to shifts opened after it.</span>
      </label>
      <div className="form-row">
        <button type="submit" className="btn">
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
