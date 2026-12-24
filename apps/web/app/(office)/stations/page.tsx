'use client';

import { PageHead } from '../../../components/PageHead';
import { useRouter } from 'next/navigation';
import { api } from '../../../components/api-client';
import { StationForm } from '../../../components/StationForm';
import { StationTable } from '../../../components/stations';
import { Outcome, useData } from '../../../components/useData';

/** SET-01, SET-14: the business's stations. */
export default function StationsPage() {
  const router = useRouter();
  const { data, act, message } = useData(api.stationDetails);

  return (
    <>
      <PageHead title="Stations" />
      <Outcome message={message} />
      {data ? <StationTable stations={data.stations} /> : null}
      {data?.mayEdit ? (
        <>
          <h2>Add a station</h2>
          <StationForm
            submitLabel="Add station"
            onSubmit={(input) =>
              void act(async () => {
                const { id } = await api.createStation(input);
                router.push(`/stations/${id}`);
              }, 'Station added.')
            }
          />
        </>
      ) : null}
    </>
  );
}
