'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import type { PlatformTenant, PlatformTenantList, TenantListFilters } from '@dip-ledger/contracts';
import { VERIFICATION_NAMES, VERIFICATION_STATUSES } from '@dip-ledger/domain';
import { api } from '../lib/api';
import {
  dayText,
  lastDayText,
  trialsBefore,
  STATUSES,
  statusOf,
  verificationOf,
} from '../lib/text';
import { Chip, Field, Problem, Table, useLoad } from './ui';

/** ADM-02. */
export function Tenants() {
  const [filters, setFilters] = useState<TenantListFilters>({});
  const load = useCallback(() => api.tenants(filters), [filters]);
  const { data, error } = useLoad(load);
  return (
    <>
      <h1>Businesses</h1>
      <Filters plans={data?.plans ?? []} filters={filters} onChange={setFilters} />
      {error ? <Problem>{error}</Problem> : null}
      {data ? (
        <TenantList list={data} onPage={(page) => setFilters({ ...filters, page: `${page}` })} />
      ) : null}
    </>
  );
}

const RANGES = [
  ['stationsMin', 'stationsMax', 'Stations', 'number'],
  ['usersMin', 'usersMax', 'Users', 'number'],
  ['createdFrom', 'createdTo', 'Created', 'date'],
  ['activeFrom', 'activeTo', 'Last activity', 'date'],
  ['trialEndsFrom', 'trialEndsTo', 'Trial ends', 'date'],
] as const;

function Filters({
  plans,
  filters,
  onChange,
}: {
  plans: PlatformTenantList['plans'];
  filters: TenantListFilters;
  onChange: (filters: TenantListFilters) => void;
}) {
  const field = (name: keyof TenantListFilters) => ({
    className: 'field',
    name,
    value: filters[name] ?? '',
    // Another filter starts at the first page again.
    onChange: (event: { target: { value: string } }) =>
      onChange({ ...filters, page: undefined, [name]: event.target.value }),
  });
  const choices = (all: readonly { key: string; name: string }[]) => (
    <>
      <option value="">All</option>
      {all.map(({ key, name }) => (
        <option key={key} value={key}>
          {name}
        </option>
      ))}
    </>
  );
  return (
    <form className="card filters" onSubmit={(event) => event.preventDefault()}>
      <Field label="Name">
        <input type="search" {...field('q')} />
      </Field>
      <Field label="Plan">
        <select {...field('plan')}>{choices(plans)}</select>
      </Field>
      <Field label="Status">
        <select {...field('status')}>{choices(STATUSES)}</select>
      </Field>
      <Field label="Verification">
        <select {...field('verification')}>
          {choices(VERIFICATION_STATUSES.map((key) => ({ key, name: VERIFICATION_NAMES[key] })))}
        </select>
      </Field>
      <details>
        <summary>More filters</summary>
        <div className="filters">
          {RANGES.map(([from, to, label, type]) => (
            <fieldset key={from}>
              <legend>{label}</legend>
              <input type={type} min={0} aria-label={`${label} from`} {...field(from)} />
              <span>to</span>
              <input type={type} min={0} aria-label={`${label} to`} {...field(to)} />
            </fieldset>
          ))}
        </div>
      </details>
      <button type="button" className="btn alt" onClick={() => onChange({})}>
        Clear
      </button>
    </form>
  );
}

export function TenantList({
  list,
  onPage,
}: {
  list: PlatformTenantList;
  onPage: (page: number) => void;
}) {
  const pages = Math.ceil(list.total / list.pageSize);
  return (
    <div className="card">
      <p className="muted">
        {list.total} {list.total === 1 ? 'business' : 'businesses'}
      </p>
      <Table<PlatformTenant>
        caption="Businesses"
        empty="No business fits these filters."
        rows={list.tenants}
        rowKey={(row) => row.id}
        columns={[
          { label: 'Name', cell: (row) => <Link href={`/tenants/${row.id}`}>{row.name}</Link> },
          { label: 'Plan', cell: (row) => `${row.plan} v${row.planVersion}` },
          { label: 'Status', cell: (row) => <Chip {...statusOf(row.status)} /> },
          { label: 'Stations', figure: true, cell: (row) => row.stations },
          { label: 'Users', figure: true, cell: (row) => row.users },
          { label: 'Created', cell: (row) => dayText(row.createdAt) },
          { label: 'Last activity', cell: (row) => dayText(row.lastActivityAt) },
          {
            label: 'Trial ends',
            cell: (row) =>
              row.status === 'trialing' ? (
                <>
                  {lastDayText(row.trialEndsAt)}
                  {row.trialsBefore > 0 ? (
                    <div className="muted">{trialsBefore(row.trialsBefore)}</div>
                  ) : null}
                </>
              ) : (
                '–'
              ),
          },
          { label: 'Verification', cell: (row) => <Chip {...verificationOf(row.verification)} /> },
        ]}
      />
      {pages > 1 ? (
        <div className="row">
          <button
            className="btn alt"
            disabled={list.page <= 1}
            onClick={() => onPage(list.page - 1)}
          >
            Newer
          </button>
          <span>
            Page {list.page} of {pages}
          </span>
          <button
            className="btn alt"
            disabled={list.page >= pages}
            onClick={() => onPage(list.page + 1)}
          >
            Older
          </button>
        </div>
      ) : null}
    </div>
  );
}
