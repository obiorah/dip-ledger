'use client';

import { reportPageError } from '@dip-ledger/error-reports/browser';
import { useEffect } from 'react';
import { Fallback } from '../components/Fallback';

/** NFR-16: a page that failed, in the brand. What went wrong stays out of sight; only the way back shows. */
export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => reportPageError(error), [error]);
  return (
    <Fallback
      title="Something went wrong"
      text="This page could not be shown. Try again, or go back to the start."
      onRetry={reset}
    />
  );
}
