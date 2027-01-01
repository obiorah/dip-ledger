'use client';

import Link from 'next/link';
import { useCallback } from 'react';
import { PageHead } from '../../../components/PageHead';
import { api } from '../../../components/api-client';
import { Card, Empty, Loading, LoadError } from '../../../components/ui';
import { Outcome, useData } from '../../../components/useData';
import { reportGroups } from '../../../lib/reports';

/** RPT-14: the reports the person may open, under their headings. Shift reports keep their own page. */
export default function ReportsPage() {
  const load = useCallback(() => api.reports.list(), []);
  const { data, message, loadFailed, reload } = useData(load);
  return (
    <>
      <PageHead title="Reports" />
      <Outcome message={loadFailed ? null : message} />
      {data ? (
        data.length === 0 ? (
          <Card>
            <Empty>No report is open to you yet. Ask the owner for access.</Empty>
          </Card>
        ) : (
          reportGroups(data).map(({ group, reports }) => (
            <Card key={group} title={group}>
              <ul className="report-list">
                {reports.map((report) => (
                  <li key={report.key}>
                    <Link href={`/reports/${report.key}`}>{report.title}</Link>
                    <p className="muted">{report.description}</p>
                  </li>
                ))}
              </ul>
            </Card>
          ))
        )
      ) : (
        <Card>
          {loadFailed ? (
            <LoadError onRetry={reload}>The reports could not be loaded.</LoadError>
          ) : (
            <Loading lines={4} label="Loading the reports" />
          )}
        </Card>
      )}
    </>
  );
}
