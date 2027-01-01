'use client';

import { reportPageError } from '@dip-ledger/error-reports/browser';
import Link from 'next/link';
import { useEffect } from 'react';

/** NFR-16: a page that failed. What went wrong stays out of sight; only the way back shows. */
export default function ErrorPage({ error }: { error: Error }) {
  useEffect(() => reportPageError(error), [error]);
  return (
    <>
      <h1>Something went wrong</h1>
      <p>This page could not be shown. Go back to the start and try again.</p>
      <p>
        <Link href="/">Back to the start</Link>
      </p>
    </>
  );
}
