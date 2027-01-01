'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import type { SetupStepKey } from '@dip-ledger/domain';
import { can } from '../lib/session';
import { api } from './api-client';
import { useOffice } from './BackOffice';
import { BusinessDetails } from './BusinessForm';
import { FuelProductTable } from './catalogue';
import { useConfirm } from './Confirm';
import { InviteForm } from './InviteForm';
import { ItemImport } from './ItemImport';
import { NewFuelProductForm } from './NewFuelProductForm';
import { PriceTable } from './prices';
import { RegisterDevice } from './RegisterDevice';
import { SetPriceForm } from './SetPriceForm';
import { InvitationTable, revokeInvitationQuestion } from './staff';
import { ChartForm, NewPumpForm, NewTankForm } from './station-forms';
import { StationForm } from './StationForm';
import { PumpTable, StationTable, TankTable } from './stations';
import { Card, LoadError, Loading } from './ui';
import { Outcome, useData, type Act } from './useData';

// ONB-03: what each step of the wizard shows. Every form is the one its own page uses, and saves by itself.

interface StepProps {
  /** Something was saved: the progress is worked out again. */
  onSaved: () => void;
}

/** useData, and after an action that worked the progress is read again. */
function useStep<T>(fetcher: () => Promise<T>, onSaved: () => void) {
  const loaded = useData(fetcher);
  const act: Act = async (action, done) => {
    const ok = await loaded.act(action, done);
    if (ok) onSaved();
    return ok;
  };
  return { ...loaded, act };
}

function Waiting({
  failed,
  text,
  onRetry,
}: {
  failed: boolean;
  text: string | undefined;
  onRetry: () => void;
}) {
  return (
    <Card>
      {failed ? (
        <LoadError onRetry={onRetry}>{text ?? 'This step did not load.'}</LoadError>
      ) : (
        <Loading lines={4} label="Loading this step" />
      )}
    </Card>
  );
}

function StationsStep({ onSaved }: StepProps) {
  const { data, act, message, loadFailed, reload } = useStep(api.stationDetails, onSaved);
  const [added, setAdded] = useState(0);
  if (!data) return <Waiting failed={loadFailed} text={message?.text} onRetry={reload} />;
  return (
    <>
      <Outcome message={message} />
      {data.stations.length > 0 ? (
        <Card title="Your stations">
          <StationTable stations={data.stations} />
        </Card>
      ) : null}
      <Card title="Add a station">
        {/* A new key after each station, so the form is empty for the next one. */}
        <StationForm
          key={added}
          submitLabel="Add station"
          onSubmit={(input) =>
            void act(() => api.createStation(input), 'Station added.').then(
              (ok) => ok && setAdded((n) => n + 1),
            )
          }
        />
      </Card>
    </>
  );
}

/** Tanks and pumps belong to one station: with several, the step asks which. */
function PerStation({
  onSaved,
  render: Render,
}: StepProps & { render: (props: StepProps & { stationId: string }) => React.ReactNode }) {
  const { data, message, loadFailed, reload } = useData(api.stationDetails);
  const [chosen, setChosen] = useState('');
  if (!data) return <Waiting failed={loadFailed} text={message?.text} onRetry={reload} />;
  const open = data.stations.filter((station) => !station.archived);
  const stationId = chosen || open[0]?.id;
  if (!stationId)
    return (
      <Card>
        <p>
          <Link href="/setup?step=stations">Add a station</Link> first.
        </p>
      </Card>
    );
  return (
    <>
      {open.length > 1 ? (
        <label className="form-field setup-station">
          Station
          <select
            className="field"
            value={stationId}
            onChange={(event) => setChosen(event.target.value)}
          >
            {open.map((station) => (
              <option key={station.id} value={station.id}>
                {station.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <Render key={stationId} stationId={stationId} onSaved={onSaved} />
    </>
  );
}

function useStation(stationId: string, onSaved: () => void) {
  const fetcher = useCallback(async () => {
    const [setup, fuel] = await Promise.all([api.stationSetup(stationId), api.fuelProducts()]);
    return { ...setup, fuel: fuel.products.filter((product) => !product.archived) };
  }, [stationId]);
  return useStep(fetcher, onSaved);
}

function StationTanks({ stationId, onSaved }: StepProps & { stationId: string }) {
  const { data, act, message, loadFailed, reload } = useStation(stationId, onSaved);
  const [tankId, setTankId] = useState<string | null>(null);
  if (!data) return <Waiting failed={loadFailed} text={message?.text} onRetry={reload} />;
  const tanks = data.tanks.filter((tank) => !tank.archived);
  // The first tank without a chart opens by itself: that is the work left here.
  const tank =
    tanks.find((one) => one.id === tankId) ?? tanks.find((one) => one.calibration.length === 0);
  return (
    <>
      <Outcome message={message} />
      {tanks.length > 0 ? (
        <Card title={`Tanks at ${data.station.name}`}>
          <TankTable tanks={tanks} selectedId={tank?.id ?? null} onSelect={setTankId} />
        </Card>
      ) : null}
      {tank ? (
        <Card key={tank.id} title={`${tank.name}: dip chart`} sub={tank.productName}>
          <ChartForm tank={tank} act={act} />
        </Card>
      ) : null}
      <Card title={`Add a tank at ${data.station.name}`}>
        <NewTankForm stationId={stationId} products={data.fuel} act={act} />
      </Card>
    </>
  );
}

function StationPumps({ stationId, onSaved }: StepProps & { stationId: string }) {
  const { data, act, message, loadFailed, reload } = useStation(stationId, onSaved);
  if (!data) return <Waiting failed={loadFailed} text={message?.text} onRetry={reload} />;
  const tanks = data.tanks.filter((tank) => !tank.archived);
  const pumps = data.pumps.filter((pump) => !pump.archived);
  return (
    <>
      <Outcome message={message} />
      {pumps.length > 0 ? (
        <Card title={`Pumps at ${data.station.name}`}>
          <PumpTable pumps={pumps} tanks={data.tanks} selectedId={null} />
        </Card>
      ) : null}
      <Card title={`Add a pump at ${data.station.name}`}>
        {tanks.length === 0 ? (
          <p>
            <Link href="/setup?step=tanks">Add a tank</Link> first: every nozzle draws from one.
          </p>
        ) : (
          <NewPumpForm stationId={stationId} tanks={tanks} act={act} />
        )}
      </Card>
    </>
  );
}

const fuelAndPrices = async () => {
  const [fuel, current] = await Promise.all([api.fuelProducts(), api.prices()]);
  return { fuel, current };
};

function PricesStep({ onSaved }: StepProps) {
  const { data, act, message, loadFailed, reload } = useStep(fuelAndPrices, onSaved);
  if (!data) return <Waiting failed={loadFailed} text={message?.text} onRetry={reload} />;
  return (
    <>
      <Outcome message={message} />
      <SetPriceForm current={data.current} act={act} />
      <Card title="Fuel prices now">
        <PriceTable current={data.current} />
      </Card>
      <Card title="Fuel products">
        <FuelProductTable products={data.fuel.products} />
        {data.fuel.mayEdit ? (
          <details className="add-form">
            <summary>Add a product</summary>
            <NewFuelProductForm act={act} />
          </details>
        ) : null}
      </Card>
    </>
  );
}

const invitesAndStations = async () => {
  const [invitations, stations] = await Promise.all([api.invitations(), api.stations()]);
  return { invitations, stations };
};

function StaffStep({ onSaved }: StepProps) {
  const { data, act, message, loadFailed, reload } = useStep(invitesAndStations, onSaved);
  const [ask, dialog] = useConfirm();
  if (!data) return <Waiting failed={loadFailed} text={message?.text} onRetry={reload} />;
  return (
    <>
      <Outcome message={message} />
      {dialog}
      <Card title="Invite someone">
        <InviteForm act={act} stations={data.stations} />
      </Card>
      {data.invitations.length > 0 ? (
        <Card title="Invitations">
          <InvitationTable
            invitations={data.invitations}
            stationName={(id) =>
              data.stations.find((station) => station.id === id)?.name ?? 'All stations'
            }
            onRevoke={(invitation) =>
              void ask(revokeInvitationQuestion(invitation.name)).then(
                (yes) =>
                  yes && act(() => api.revokeInvitation(invitation.id), 'Invitation revoked.'),
              )
            }
          />
        </Card>
      ) : null}
    </>
  );
}

function DevicesStep({ onSaved }: StepProps) {
  const { me } = useOffice();
  const { data, fail, message, loadFailed, reload } = useData(api.stations);
  if (!data) return <Waiting failed={loadFailed} text={message?.text} onRetry={reload} />;
  return (
    <>
      <Outcome message={message} />
      <Card title="Register a phone" sub="Press Done once the phone says it is registered.">
        <RegisterDevice
          registerAt={data.filter((station) => can(me, 'device.register', station.id))}
          onError={fail}
          onDone={async () => onSaved()}
        />
      </Card>
    </>
  );
}

/** The first shift is made on the phone, so here is only what to check before it. */
function FirstShiftStep() {
  return (
    <Card title="Before the first shift">
      <ol className="counts">
        <li>The station phone is registered and shows the station’s name.</li>
        <li>The attendant has chosen a PIN in the app.</li>
        <li>Every fuel has a price, and every nozzle its starting meter.</li>
        <li>The manager has dipped each tank.</li>
        <li>The attendant opens a shift, sells, and closes it with the closing meters.</li>
      </ol>
      <p>
        This step is done when the first shift is closed. It then shows under{' '}
        <Link href="/shifts">Shifts</Link>.
      </p>
    </Card>
  );
}

export function StepBody({ step, onSaved }: StepProps & { step: SetupStepKey }) {
  switch (step) {
    case 'business':
      return <BusinessDetails onSaved={onSaved} />;
    case 'stations':
      return <StationsStep onSaved={onSaved} />;
    case 'tanks':
      return <PerStation key="tanks" render={StationTanks} onSaved={onSaved} />;
    case 'pumps':
      return <PerStation key="pumps" render={StationPumps} onSaved={onSaved} />;
    case 'prices':
      return <PricesStep onSaved={onSaved} />;
    case 'catalogue':
      return <ItemImport onImported={onSaved} />;
    case 'staff':
      return <StaffStep onSaved={onSaved} />;
    case 'devices':
      return <DevicesStep onSaved={onSaved} />;
    case 'first_shift':
      return <FirstShiftStep />;
  }
}
