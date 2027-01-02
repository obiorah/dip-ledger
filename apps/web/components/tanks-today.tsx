'use client';

// WET-07, WET-08 on Home (web redesign part A, the Tanks card): litres in each tank, and yesterday's result.
import Link from 'next/link';
import { useCallback } from 'react';
import type { Station } from '../lib/api';
import { api } from './api-client';
import { Card, Loading, LoadError } from './ui';
import { useData } from './useData';
import { useLiveRefresh } from './useLiveRefresh';
import { TanksTodayTable } from './wet-stock';

export function TanksCard({
  stations,
  today,
}: {
  /** The stations to show: the one picked on Home, or every one the person sees tanks at. */
  stations: readonly Station[];
  today: string;
}) {
  const one = stations.length === 1 ? stations[0] : undefined;
  const oneId = one?.id;
  const load = useCallback(
    async () => (await api.wetStock.today(today, oneId)).tanks,
    [today, oneId],
  );
  const { data, loadFailed, reload, refresh } = useData(load);
  useLiveRefresh(refresh);
  return (
    <Card
      title="Tanks"
      sub="Litres in each tank by the books, and any loss or gain beyond the limit yesterday."
      actions={
        <Link
          className="btn alt"
          href={one ? `/tanks?station=${encodeURIComponent(one.id)}` : '/tanks'}
        >
          See tanks
        </Link>
      }
    >
      {data ? (
        <TanksTodayTable rows={data} several={stations.length > 1} />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>The tanks could not be loaded.</LoadError>
      ) : (
        <Loading lines={3} label="Loading the tanks" />
      )}
    </Card>
  );
}
