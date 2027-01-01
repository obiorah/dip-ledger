'use client';

import { useState, type FormEvent } from 'react';
import type { CompanyDetails } from '../lib/setup';
import { api } from './api-client';
import { Card, LoadError, Loading } from './ui';
import { Outcome, useData } from './useData';

const LOGO_TYPES = 'image/png,image/jpeg,image/webp';

/** PLT-14, ONB-03: the business's details, used by the setup wizard and by Settings. */
export function BusinessDetails({ onSaved }: { onSaved?: () => void }) {
  const { data, act, message, loadFailed, reload } = useData(api.companyDetails);
  return (
    <Card
      className="settings-card"
      id="business-details"
      title="Business details"
      sub="Receipts and reports show them."
    >
      {loadFailed ? null : <Outcome message={message} />}
      {data ? (
        <BusinessForm
          details={data}
          onSubmit={(details, logo) =>
            void act(async () => {
              await api.updateSettings(details);
              if (logo) await api.uploadLogo(logo);
            }, 'Business details saved.').then((ok) => ok && onSaved?.())
          }
        />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>
          {message?.text ?? 'The business details did not load.'}
        </LoadError>
      ) : (
        <Loading lines={4} label="Loading the business details" />
      )}
    </Card>
  );
}

type Saved = Pick<CompanyDetails, 'name' | 'rcNumber' | 'tin' | 'address'>;

export function BusinessForm({
  details,
  onSubmit,
}: {
  details: CompanyDetails;
  onSubmit: (details: Saved, logo: File | null) => void;
}) {
  const [form, setForm] = useState({
    name: details.name,
    rcNumber: details.rcNumber ?? '',
    tin: details.tin ?? '',
    address: details.address ?? '',
  });
  const [logo, setLogo] = useState<File | null>(null);
  const field = (key: keyof typeof form, label: string, maxLength: number, required = false) => (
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
    onSubmit(
      {
        name: form.name.trim(),
        rcNumber: form.rcNumber.trim() || null,
        tin: form.tin.trim() || null,
        address: form.address.trim() || null,
      },
      logo,
    );
  };
  return (
    <form onSubmit={submit} className="setup-form">
      {field('name', 'Name of the business', 160, true)}
      {field('rcNumber', 'RC number (from the CAC certificate)', 40)}
      {field('tin', 'TIN (tax identification number)', 40)}
      {field('address', 'Address', 500)}
      {/* The logo is a short-lived link to the tenant's own file, so next/image has nothing to add. */}
      {details.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="logo-now" src={details.logoUrl} alt="The logo now" />
      ) : null}
      <label className="form-field">
        Logo (optional: PNG, JPEG or WebP)
        <input
          type="file"
          accept={LOGO_TYPES}
          onChange={(event) => setLogo(event.target.files?.[0] ?? null)}
        />
      </label>
      <div className="form-row">
        <button type="submit" className="btn">
          Save details
        </button>
      </div>
    </form>
  );
}
