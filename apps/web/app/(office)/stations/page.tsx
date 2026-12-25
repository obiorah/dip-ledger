'use client';

import { PageHead } from '../../../components/PageHead';
import { useRouter } from 'next/navigation';
import { api } from '../../../components/api-client';
import { StationForm } from '../../../components/StationForm';
import { StationTable } from '../../../components/stations';
import { Card, LoadError, Loading } from '../../../components/ui';
import { Outcome, useData } from '../../../components/useData';

/** SET-01, SET-14: the business's stations. */
export default function StationsPage() {
  const router = useRouter();
  const { data, act, message, loadFailed, reload } = useData(api.stationDetails);

  return (
    <>
      <PageHead title="Stations" />
      {loadFailed ? null : <Outcome message={message} />}
      <div className="cards">
        <Card title="Your stations">
          {data ? (
            <StationTable stations={data.stations} />
          ) : loadFailed ? (
            <LoadError onRetry={reload}>{message?.text ?? 'The stations did not load.'}</LoadError>
          ) : (
            <Loading lines={3} label="Loading the stations" />
          )}
        </Card>
        {data?.mayEdit ? (
          <Card
            title="Add a station"
            sub="It opens once it is added, ready for its tanks and pumps."
          >
            <StationForm
              submitLabel="Add station"
              onSubmit={(input) =>
                void act(async () => {
                  const { id } = await api.createStation(input);
                  router.push(`/stations/${id}`);
                }, 'Station added.')
              }
            />
          </Card>
        ) : null}
      </div>
    </>
  );
}
