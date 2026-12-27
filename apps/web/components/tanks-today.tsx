'use client';

// WET-07, WET-08 on Home (web redesign part A, the Tanks card): litres in each tank, and yesterday's result.
import Link from 'next/link';
import { useCallback } from 'react';
import type { Station } from '../lib/api';
import { api } from './api-client';
import { Card, Loading, LoadError } from './ui';
import { useData, useRefresh } from './useData';
import { TanksTodayTable, type TankToday } from './wet-stock';

export function TanksCard({
  stations,
  today,
}: {
  /** The stations to show: the one picked on Home, or every one the person sees tanks at. */
  stations: readonly Station[];
  today: string;
}) {
  // The stations as text, so a new list of the same stations does not load again.
  const wanted = JSON.stringify(stations.map((each) => ({ id: each.id, name: each.name })));
  const load = useCallback(async () => {
    const list = JSON.parse(wanted) as { id: string; name: string }[];
    const days = await Promise.all(
      list.map(async (station) => {
        const [day, trend] = await Promise.all([
          api.wetStock.reconciliation(station.id, today),
          api.wetStock.trend(station.id, today),
        ]);
        return day.tanks.map((tank): TankToday => {
          const days = trend.tanks.find((each) => each.tankId === tank.tankId)?.days ?? [];
          return {
            stationId: station.id,
            stationName: station.name,
            tank,
            yesterday: days.length > 1 ? days[days.length - 2]! : null,
          };
        });
      }),
    );
    return days.flat();
  }, [wanted, today]);
  const { data, loadFailed, reload, refresh } = useData(load);
  useRefresh(refresh);
  const one = stations.length === 1 ? stations[0] : undefined;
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
