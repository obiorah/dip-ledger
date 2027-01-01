'use client';

import { SUPPORT_NAME, SUPPORT_USER_ID } from '@dip-ledger/domain';
import { PageHead } from '../../../components/PageHead';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { AuditPage, AuditPageAt, StaffMember } from '../../../lib/api';
import { can } from '../../../lib/session';
import { api } from '../../../components/api-client';
import {
  auditFilters,
  AuditPager,
  AuditTable,
  EMPTY_AUDIT_FORM,
  type AuditForm,
} from '../../../components/audit';
import { useOffice } from '../../../components/BackOffice';
import { Card, ErrorNote, LoadError, Loading } from '../../../components/ui';

/** PLT-13: search the audit log by date, user, station, action and record; export it as CSV. */
export default function AuditPage() {
  const { me, stations, stationName } = useOffice();
  const [form, setForm] = useState<AuditForm>(EMPTY_AUDIT_FORM);
  const [page, setPage] = useState<AuditPage | null>(null);
  // The filters of the page shown: Newer and Older keep them while the form is being changed.
  const [shown, setShown] = useState<AuditForm>(EMPTY_AUDIT_FORM);
  const [people, setPeople] = useState<StaffMember[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const search = useCallback(async (current: AuditForm, at: AuditPageAt = {}) => {
    setMessage(null);
    try {
      setPage(await api.audit(auditFilters(current), at));
      setShown(current);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not load the audit log.');
    }
  }, []);

  useEffect(() => {
    let live = true;
    api
      .audit(auditFilters(EMPTY_AUDIT_FORM))
      .then((result) => {
        if (live) setPage(result);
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
    id === null
      ? 'System'
      : id === SUPPORT_USER_ID
        ? SUPPORT_NAME
        : (names.get(id) ?? id.slice(0, 8));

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

  const field = (label: string, control: ReactNode) => (
    <label className="filter-field">
      <span>{label}</span>
      {control}
    </label>
  );

  return (
    <>
      <PageHead title="Audit log" />
      <div className="cards">
        <Card title="Audit log" sub="Who did what, where and when, newest first.">
          <form onSubmit={submit} className="filters item-filters">
            {field(
              'From',
              <input
                className="field"
                type="date"
                value={form.fromDay}
                onChange={set('fromDay')}
              />,
            )}
            {field(
              'To',
              <input className="field" type="date" value={form.toDay} onChange={set('toDay')} />,
            )}
            {people.length > 0
              ? field(
                  'Who',
                  <select className="field" value={form.userId} onChange={set('userId')}>
                    <option value="">Anyone</option>
                    {people.map((person) => (
                      <option key={person.membershipId} value={person.userId}>
                        {person.name}
                      </option>
                    ))}
                  </select>,
                )
              : null}
            {field(
              'Station',
              <select className="field" value={form.stationId} onChange={set('stationId')}>
                <option value="">Any</option>
                {stations.map((station) => (
                  <option key={station.id} value={station.id}>
                    {station.name}
                  </option>
                ))}
              </select>,
            )}
            {field(
              'Action',
              <input
                className="field"
                placeholder="e.g. staff.invite"
                value={form.action}
                onChange={set('action')}
              />,
            )}
            {field(
              'Record type',
              <input
                className="field"
                placeholder="e.g. device"
                value={form.entityType}
                onChange={set('entityType')}
              />,
            )}
            {field(
              'Record id',
              <input className="field" value={form.entityId} onChange={set('entityId')} />,
            )}
            <button type="submit" className="btn">
              Search
            </button>
            <button type="button" className="btn alt" onClick={() => void exportCsv()}>
              Export CSV
            </button>
          </form>
          {message && page ? (
            <ErrorNote>
              <p>{message}</p>
            </ErrorNote>
          ) : null}
          {page ? (
            <>
              <AuditTable entries={page.entries} userName={userName} stationName={stationName} />
              <AuditPager page={page} onPage={(at) => void search(shown, at)} />
            </>
          ) : message ? (
            <LoadError onRetry={() => void search(form)}>{message}</LoadError>
          ) : (
            <Loading lines={4} label="Loading the audit log" />
          )}
        </Card>
      </div>
    </>
  );
}
