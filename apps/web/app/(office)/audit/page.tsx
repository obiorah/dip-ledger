'use client';

import { PageHead } from '../../../components/PageHead';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AuditEntry, StaffMember } from '../../../lib/api';
import { can } from '../../../lib/session';
import { api } from '../../../components/api-client';
import {
  auditFilters,
  AuditTable,
  EMPTY_AUDIT_FORM,
  type AuditForm,
} from '../../../components/audit';
import { useOffice } from '../../../components/BackOffice';

/** PLT-13: search the audit log by date, user, station, action and record; export it as CSV. */
export default function AuditPage() {
  const { me, stations, stationName } = useOffice();
  const [form, setForm] = useState<AuditForm>(EMPTY_AUDIT_FORM);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [people, setPeople] = useState<StaffMember[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const search = useCallback(async (current: AuditForm) => {
    setMessage(null);
    try {
      setEntries((await api.audit(auditFilters(current))).entries);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not load the audit log.');
    }
  }, []);

  useEffect(() => {
    let live = true;
    api
      .audit(auditFilters(EMPTY_AUDIT_FORM))
      .then((result) => {
        if (live) setEntries(result.entries);
      })
      .catch((error: unknown) => {
        if (live) {
          setMessage(error instanceof Error ? error.message : 'Could not load the audit log.');
        }
      });
    // Names for the "who" column; an accountant may not list staff, and then sees ids.
    if (can(me, 'staff.edit')) {
      api
        .staff()
        .then((list) => {
          if (live) setPeople(list);
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [me]);

  const names = new Map(people.map((person) => [person.userId, person.name]));
  const userName = (id: string | null) =>
    id === null ? 'System' : (names.get(id) ?? id.slice(0, 8));

  const set = (key: keyof AuditForm) => (event: { target: { value: string } }) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void search(form);
  };

  const exportCsv = async () => {
    setMessage(null);
    try {
      const csv = await api.auditCsv(auditFilters(form));
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'audit-log.csv';
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not export the audit log.');
    }
  };

  return (
    <>
      <PageHead title="Audit log" />
      <form onSubmit={submit} className="filters">
        <label>
          From
          <input type="date" value={form.fromDay} onChange={set('fromDay')} />
        </label>
        <label>
          To
          <input type="date" value={form.toDay} onChange={set('toDay')} />
        </label>
        {people.length > 0 ? (
          <label>
            Who
            <select value={form.userId} onChange={set('userId')}>
              <option value="">Anyone</option>
              {people.map((person) => (
                <option key={person.membershipId} value={person.userId}>
                  {person.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          Station
          <select value={form.stationId} onChange={set('stationId')}>
            <option value="">Any</option>
            {stations.map((station) => (
              <option key={station.id} value={station.id}>
                {station.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Action
          <input placeholder="e.g. staff.invite" value={form.action} onChange={set('action')} />
        </label>
        <label>
          Record type
          <input placeholder="e.g. device" value={form.entityType} onChange={set('entityType')} />
        </label>
        <label>
          Record id
          <input value={form.entityId} onChange={set('entityId')} />
        </label>
        <button type="submit">Search</button>
        <button type="button" onClick={() => void exportCsv()}>
          Export CSV
        </button>
      </form>
      {message ? <p className="error">{message}</p> : null}
      <AuditTable entries={entries} userName={userName} stationName={stationName} />
    </>
  );
}
