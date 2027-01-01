'use client';

import Link from 'next/link';
import type { PlatformLogEntry } from '@dip-ledger/contracts';
import { api } from '../lib/api';
import { actionText, changeText, timeText } from '../lib/text';
import { Problem, Table, useLoad, type Column } from './ui';

/** ADM-01, ADM-04: what platform admins did. */
export function AdminLog() {
  const { data, error } = useLoad(api.log);
  return (
    <>
      <h1>Admin log</h1>
      <p className="muted">The latest 200 entries. Nobody can change or delete them.</p>
      {error ? <Problem>{error}</Problem> : null}
      {data ? (
        <div className="card">
          <LogTable entries={data} withTenant />
        </div>
      ) : null}
    </>
  );
}

export function LogTable({
  entries,
  withTenant,
}: {
  entries: PlatformLogEntry[];
  withTenant?: boolean;
}) {
  const tenant: Column<PlatformLogEntry> = {
    label: 'Business',
    cell: (row) => (row.tenantId ? <Link href={`/tenants/${row.tenantId}`}>Open</Link> : '–'),
  };
  return (
    <Table
      caption="Admin log"
      empty="Nothing yet."
      rows={entries}
      rowKey={(row) => row.seq}
      columns={[
        { label: 'When', cell: (row) => timeText(row.at) },
        { label: 'Who', cell: (row) => row.admin ?? 'On the server' },
        { label: 'What', cell: actionText },
        ...(withTenant ? [tenant] : []),
        { label: 'Detail', cell: (row) => changeText(row) || '–' },
        { label: 'Reason', cell: (row) => row.reason ?? '–' },
      ]}
    />
  );
}
