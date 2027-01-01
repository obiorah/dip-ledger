'use client';

// ADM-02, ADM-03, NFR-08: the owners and managers a Dip Ledger person may call. Nothing is sent from here.
import Link from 'next/link';
import { useCallback, useState } from 'react';
import type { ContactFilters, PlatformContact, PlatformContactList } from '@dip-ledger/contracts';
import { callLink, readPhone, ROLE_NAMES, showPhone, whatsAppLink } from '@dip-ledger/domain';
import { api, given } from '../lib/api';
import { dayText, statusOf } from '../lib/text';
import { ActionForm, Card, Chip, Field, Problem, Table, useLoad, type Column } from './ui';

const OFFERS = [
  { key: 'yes', name: 'Yes' },
  { key: 'no', name: 'No' },
  { key: 'unanswered', name: 'Not answered, so no' },
] as const;

/** A number with its link; one that cannot be read has none. */
function PhoneNumber({ value, link }: { value: string | null; link: (stored: string) => string }) {
  if (!value) return '–';
  if (!readPhone(value)) return `${value} (not a full number)`;
  return (
    <a
      href={link(value)}
      {...(link === whatsAppLink ? { target: '_blank', rel: 'noreferrer' } : {})}
    >
      {showPhone(value)}
    </a>
  );
}

const roleText = ({ roles, stations }: PlatformContact) =>
  roles
    .map((role) =>
      role === 'station_manager' && stations.length > 0
        ? `${ROLE_NAMES[role]} at ${stations.join(', ')}`
        : ROLE_NAMES[role],
    )
    .join(', ');

const COLUMNS: Column<PlatformContact>[] = [
  {
    label: 'Name',
    cell: (row) => (
      <>
        {row.name}
        {row.email ? <div className="muted">{row.email}</div> : null}
      </>
    ),
  },
  {
    label: 'Role',
    cell: (row) => <span className="whole">{roleText(row)}</span>,
  },
  {
    label: 'Calls (not checked)',
    cell: (row) => <PhoneNumber value={row.phone} link={callLink} />,
  },
  {
    label: 'WhatsApp (not checked)',
    cell: (row) => <PhoneNumber value={row.whatsapp} link={whatsAppLink} />,
  },
  {
    label: 'Offers',
    cell: (row) =>
      `${OFFERS.find(({ key }) => key === row.offers)!.name}${row.offersAt ? `, ${dayText(row.offersAt)}` : ''}`,
  },
];

export function ContactTable({
  contacts,
  withBusiness = false,
}: {
  contacts: PlatformContact[];
  withBusiness?: boolean;
}) {
  const business: Column<PlatformContact>[] = [
    {
      label: 'Business',
      cell: (row) => <Link href={`/tenants/${row.tenantId}`}>{row.tenantName}</Link>,
    },
    {
      label: 'Plan',
      cell: (row) => (
        <>
          {row.plan} <Chip {...statusOf(row.status)} />
        </>
      ),
    },
  ];
  return (
    <Table
      caption="Contacts"
      empty="Nobody fits."
      rows={contacts}
      rowKey={(row) => `${row.tenantId} ${row.userId}`}
      columns={withBusiness ? [...business, ...COLUMNS] : COLUMNS}
    />
  );
}

export function Contacts() {
  const [filters, setFilters] = useState<ContactFilters>({});
  const [page, setPage] = useState(1);
  const load = useCallback(() => api.contacts({ ...filters, page: `${page}` }), [filters, page]);
  const { data, error } = useLoad(load);
  const change = (next: ContactFilters) => {
    setFilters(next);
    setPage(1);
  };
  return (
    <>
      <h1>Contacts</h1>
      <p className="muted">
        Owners and station managers, with the numbers they gave us. Nobody has checked the numbers.
        Call or message about offers only people who said yes.
      </p>
      <Filters plans={data?.plans ?? []} filters={filters} onChange={change} />
      {error ? <Problem>{error}</Problem> : null}
      {data ? <ContactList list={data} onPage={setPage} /> : null}
      <Card title="Make a file">
        <ExportForm filters={filters} />
      </Card>
    </>
  );
}

function Filters({
  plans,
  filters,
  onChange,
}: {
  plans: PlatformContactList['plans'];
  filters: ContactFilters;
  onChange: (filters: ContactFilters) => void;
}) {
  const choose = (
    name: keyof ContactFilters,
    label: string,
    options: readonly { key: string; name: string }[],
  ) => (
    <Field label={label}>
      <select
        className="field"
        value={filters[name] ?? ''}
        onChange={(event) => onChange({ ...filters, [name]: event.target.value })}
      >
        <option value="">All</option>
        {options.map(({ key, name: shown }) => (
          <option key={key} value={key}>
            {shown}
          </option>
        ))}
      </select>
    </Field>
  );
  return (
    <form className="card filters" onSubmit={(event) => event.preventDefault()}>
      <Field label="Person or business">
        <input
          className="field"
          type="search"
          value={filters.q ?? ''}
          onChange={(event) => onChange({ ...filters, q: event.target.value })}
        />
      </Field>
      {choose('role', 'Role', [
        { key: 'owner', name: 'Owners' },
        { key: 'station_manager', name: 'Station managers' },
      ])}
      {choose('plan', 'Plan', plans)}
      {choose('pays', 'Trial or paying', [
        { key: 'trial', name: 'On trial' },
        { key: 'paying', name: 'Paying' },
      ])}
      {choose('offers', 'Offers', OFFERS)}
      <button type="button" className="btn alt" onClick={() => onChange({})}>
        Clear
      </button>
    </form>
  );
}

export function ContactList({
  list,
  onPage,
}: {
  list: PlatformContactList;
  onPage: (page: number) => void;
}) {
  const pages = Math.ceil(list.total / list.pageSize);
  return (
    <div className="card">
      <p className="muted">
        {list.total} {list.total === 1 ? 'person' : 'people'}
      </p>
      <ContactTable contacts={list.contacts} withBusiness />
      {pages > 1 ? (
        <div className="row">
          <button
            className="btn alt"
            disabled={list.page <= 1}
            onClick={() => onPage(list.page - 1)}
          >
            Back
          </button>
          <span>
            Page {list.page} of {pages}
          </span>
          <button
            className="btn alt"
            disabled={list.page >= pages}
            onClick={() => onPage(list.page + 1)}
          >
            Next
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** NFR-08: what the file is for has to be said, and is written in the admin log. */
export function ExportForm({ filters }: { filters: ContactFilters }) {
  return (
    <ActionForm
      button="Make the file"
      done="The file is made, and the admin log says so."
      send={async ({ purpose, format }) => {
        const wanted = {
          ...given(filters),
          purpose: purpose as 'support' | 'marketing',
          format: format as 'xlsx' | 'csv',
        };
        const url = URL.createObjectURL(await api.exportContacts(wanted));
        const link = document.createElement('a');
        link.href = url;
        link.download = `dip-ledger-contacts-${wanted.purpose}.${wanted.format}`;
        link.click();
        URL.revokeObjectURL(url);
      }}
    >
      <p className="muted">It holds the people who fit the filters above.</p>
      <Field label="What is it for?">
        <select className="field" name="purpose" required defaultValue="">
          <option value="" disabled>
            Choose…
          </option>
          <option value="support">Helping them with Dip Ledger</option>
          <option value="marketing">Offers: only people who said yes</option>
        </select>
      </Field>
      <Field label="Kind of file">
        <select className="field" name="format">
          <option value="xlsx">Excel</option>
          <option value="csv">CSV</option>
        </select>
      </Field>
    </ActionForm>
  );
}
