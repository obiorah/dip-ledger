'use client';

import Link from 'next/link';
import { use, useCallback, useState, type FormEvent } from 'react';
import {
  lowLevelText,
  type MeterReset,
  type Nozzle,
  type NozzleInput,
  type Pump,
  type Tank,
} from '../../../../lib/setup';
import { formatLagos } from '../../../../lib/time';
import { api } from '../../../../components/api-client';
import { PageHead } from '../../../../components/PageHead';
import { StationForm } from '../../../../components/StationForm';
import { archiveQuestion, useConfirm, type Question } from '../../../../components/Confirm';
import {
  ChartForm,
  NewPumpForm,
  NewTankForm,
  NO_NOZZLE,
  NozzleFields,
  TankForm,
} from '../../../../components/station-forms';
import { LicenceCard } from '../../../../components/licence';
import { pumpStatus, PumpTable, TankTable } from '../../../../components/stations';
import { Card, Chip, LoadError, Loading } from '../../../../components/ui';
import { errorText, Outcome, useData, type Act } from '../../../../components/useData';
import { usePlanAccess } from '../../../../components/plan-access';

/** SET-01, SET-03 to SET-06, SET-14: one station: details, tanks, pumps and nozzles. */
export default function StationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const fetcher = useCallback(async () => {
    const [setup, fuel] = await Promise.all([api.stationSetup(id), api.fuelProducts()]);
    return { ...setup, fuel: fuel.products.filter((product) => !product.archived) };
  }, [id]);
  const { data, act, message, loadFailed, reload } = useData(fetcher);
  const [tankId, setTankId] = useState<string | null>(null);
  // BIL-08: tanks and pumps belong to the fuel shifts.
  const fuelAccess = usePlanAccess(['forecourt.shifts']);
  const [pumpId, setPumpId] = useState<string | null>(null);
  const [ask, confirmDialog] = useConfirm();
  const allStations = (
    <Link href="/stations" className="btn alt">
      All stations
    </Link>
  );

  if (!data)
    return (
      <>
        <PageHead title="Station" actions={allStations} />
        <Card>
          {loadFailed ? (
            <LoadError onRetry={reload}>{message?.text ?? 'The station did not load.'}</LoadError>
          ) : (
            <Loading lines={5} label="Loading the station" />
          )}
        </Card>
      </>
    );
  const { station, tanks, pumps, mayEdit, fuel } = data;
  const maySetPumps = mayEdit && fuelAccess === 'all';
  const maySetPumpService = data.maySetPumpService && fuelAccess === 'all';
  const tank = tanks.find((one) => one.id === tankId);
  const pump = pumps.find((one) => one.id === pumpId);
  const activeTanks = tanks.filter((one) => !one.archived);
  const place = [
    [station.address, station.lga, station.state].filter(Boolean).join(', '),
    station.nmdpraLicenceNo ? `NMDPRA licence ${station.nmdpraLicenceNo}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <PageHead
        title={
          <>
            {station.name} ({station.code})
            {station.archived ? (
              <>
                {' '}
                <Chip tone="plain">Archived</Chip>
              </>
            ) : null}
          </>
        }
        // Someone who may not edit reads the address here; an editor has it in Station details too.
        sub={mayEdit ? undefined : place}
        actions={allStations}
      />
      <Outcome message={message} />
      {confirmDialog}
      <div className="cards">
        {fuelAccess === 'none' ? null : (
          <>
            <Card title="Tanks">
              <TankTable
                tanks={tanks}
                selectedId={tankId}
                onSelect={maySetPumps ? setTankId : null}
              />
              {maySetPumps ? (
                <details className="add-form">
                  <summary>Add a tank</summary>
                  <NewTankForm stationId={id} products={fuel} act={act} />
                </details>
              ) : null}
            </Card>
            {tank && maySetPumps ? (
              <Card
                key={tank.id}
                focus
                className="change-card"
                title={`Change ${tank.name}`}
                sub={`${tank.productName} · alert now: ${lowLevelText(tank)}`}
                actions={<CloseButton onClose={() => setTankId(null)} />}
              >
                <TankForm tank={tank} act={act} />
                <ChartForm tank={tank} act={act} />
                <ArchiveButton
                  what={tank}
                  ask={ask}
                  onToggle={(archived) =>
                    act(
                      () => api.updateTank(tank.id, { archived }),
                      archived ? 'Tank archived.' : 'Tank is active again.',
                    )
                  }
                />
              </Card>
            ) : null}

            <Card title="Pumps and nozzles">
              <PumpTable
                pumps={pumps}
                tanks={tanks}
                selectedId={pumpId}
                actions={
                  maySetPumps || maySetPumpService
                    ? (one) => (
                        <button
                          type="button"
                          className="btn alt"
                          aria-label={`Change ${one.name}`}
                          aria-expanded={one.id === pumpId}
                          onClick={() => setPumpId(one.id)}
                        >
                          Change
                        </button>
                      )
                    : undefined
                }
              />
              {maySetPumps ? (
                <details className="add-form">
                  <summary>Add a pump</summary>
                  {activeTanks.length === 0 ? (
                    <p>Add a tank first: every nozzle draws from one.</p>
                  ) : (
                    <NewPumpForm stationId={id} tanks={activeTanks} act={act} />
                  )}
                </details>
              ) : null}
            </Card>
            {pump ? (
              <Card
                key={pump.id}
                focus
                className="change-card"
                title={`Change ${pump.name}`}
                sub={pumpStatus(pump)}
                actions={<CloseButton onClose={() => setPumpId(null)} />}
              >
                {maySetPumpService ? <ServiceForm pump={pump} act={act} /> : null}
                {maySetPumps ? (
                  <PumpForms pump={pump} tanks={activeTanks} act={act} ask={ask} />
                ) : null}
              </Card>
            ) : null}
          </>
        )}

        <LicenceCard stationId={id} />
        {mayEdit ? (
          <Card title="Station details">
            <StationForm
              station={station}
              submitLabel="Save details"
              onSubmit={(input) => void act(() => api.updateStation(id, input), 'Details saved.')}
            />
            <ArchiveButton
              what={station}
              ask={ask}
              onToggle={(archived) =>
                act(
                  () => api.updateStation(id, { archived }),
                  archived ? 'Station archived. Its records are kept.' : 'Station is active again.',
                )
              }
            />
          </Card>
        ) : null}
      </div>
    </>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="btn alt" onClick={onClose}>
      Close
    </button>
  );
}

type Ask = (question: Question) => Promise<boolean>;

/** SET-14: nothing is deleted, and archiving asks first, in the shared dialog. Using again does not ask. */
function ArchiveButton({
  what,
  ask,
  onToggle,
}: {
  what: { name: string; archived: boolean };
  ask: Ask;
  onToggle: (archived: boolean) => void;
}) {
  return (
    <div className="form-row archive-row">
      <button
        type="button"
        className={what.archived ? 'btn alt' : 'btn danger'}
        onClick={() =>
          void (async () => {
            if (what.archived || (await ask(archiveQuestion(what.name)))) onToggle(!what.archived);
          })()
        }
      >
        {what.archived ? `Use ${what.name} again` : `Archive ${what.name}`}
      </button>
    </div>
  );
}

/** SET-06, SET-S4. */
function ServiceForm({ pump, act }: { pump: Pump; act: Act }) {
  const [reason, setReason] = useState('');
  const out = pump.outOfServiceAt !== null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(
      () => api.setPumpService(pump.id, !out, out ? null : reason),
      out ? `${pump.name} is back in service.` : `${pump.name} is out of service.`,
    ).then((ok) => ok && setReason(''));
  };
  return (
    <form onSubmit={submit} className="form-row setup-form">
      {out ? null : (
        <input
          className="field grow"
          aria-label="Reason"
          placeholder="Reason, e.g. leaking hose"
          required
          maxLength={300}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      )}
      <button type="submit" className={out ? 'btn' : 'btn danger'}>
        {out ? 'Put back in service' : 'Take out of service'}
      </button>
    </form>
  );
}

function PumpForms({ pump, tanks, act, ask }: { pump: Pump; tanks: Tank[]; act: Act; ask: Ask }) {
  const [name, setName] = useState(pump.name);
  const [added, setAdded] = useState<NozzleInput>(NO_NOZZLE);
  return (
    <>
      <h3>Pump name</h3>
      <form
        className="form-row setup-form"
        onSubmit={(event) => {
          event.preventDefault();
          void act(() => api.updatePump(pump.id, { name }), 'Pump saved.');
        }}
      >
        <input
          className="field grow"
          aria-label="Pump name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" className="btn">
          Save name
        </button>
      </form>
      {pump.nozzles.map((nozzle) => (
        <NozzleForms key={nozzle.id} nozzle={nozzle} tanks={tanks} act={act} ask={ask} />
      ))}
      <h3>Add a nozzle</h3>
      <form
        className="setup-form"
        onSubmit={(event) => {
          event.preventDefault();
          void act(() => api.addNozzle(pump.id, added), 'Nozzle added.').then(
            (ok) => ok && setAdded(NO_NOZZLE),
          );
        }}
      >
        <NozzleFields value={added} tanks={tanks} onChange={setAdded} />
        <div className="form-row">
          <button type="submit" className="btn">
            Add nozzle
          </button>
        </div>
      </form>
      <ArchiveButton
        what={pump}
        ask={ask}
        onToggle={(archived) =>
          act(
            () => api.updatePump(pump.id, { archived }),
            archived ? 'Pump archived.' : 'Pump is active again.',
          )
        }
      />
    </>
  );
}

function NozzleForms({
  nozzle,
  tanks,
  act,
  ask,
}: {
  nozzle: Nozzle;
  tanks: Tank[];
  act: Act;
  ask: Ask;
}) {
  const [name, setName] = useState(nozzle.name);
  const [tankId, setTankId] = useState(nozzle.tankId);
  return (
    <>
      <h3>
        Nozzle {nozzle.name}
        {nozzle.archived ? (
          <>
            {' '}
            <Chip tone="plain">Archived</Chip>
          </>
        ) : null}
      </h3>
      <form
        className="form-row setup-form"
        onSubmit={(event) => {
          event.preventDefault();
          void act(() => api.updateNozzle(nozzle.id, { name, tankId }), 'Nozzle saved.');
        }}
      >
        <input
          className="field"
          aria-label="Nozzle name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <select
          className="field grow"
          aria-label="Draws from"
          value={tankId}
          onChange={(event) => setTankId(event.target.value)}
        >
          {tanks.map((tank) => (
            <option key={tank.id} value={tank.id}>
              {tank.name} ({tank.productName})
            </option>
          ))}
        </select>
        <button type="submit" className="btn">
          Save nozzle
        </button>
        <button
          type="button"
          className={nozzle.archived ? 'btn alt' : 'btn alt danger-text'}
          aria-label={
            nozzle.archived ? `Use nozzle ${nozzle.name} again` : `Archive nozzle ${nozzle.name}`
          }
          onClick={() =>
            void (async () => {
              // SET-14: archiving a nozzle asks first, as a tank, pump or station does.
              if (!nozzle.archived && !(await ask(archiveQuestion(`nozzle ${nozzle.name}`))))
                return;
              await act(
                () => api.updateNozzle(nozzle.id, { archived: !nozzle.archived }),
                nozzle.archived ? 'Nozzle is active again.' : 'Nozzle archived.',
              );
            })()
          }
        >
          {nozzle.archived ? 'Use again' : 'Archive'}
        </button>
      </form>
      <MeterResetForm nozzle={nozzle} act={act} />
    </>
  );
}

/** SET-05: the only way to change a meter once it is set. */
function MeterResetForm({ nozzle, act }: { nozzle: Nozzle; act: Act }) {
  const empty = { oldFinal: '', newStart: '', reason: '' };
  const [form, setForm] = useState(empty);
  const [photo, setPhoto] = useState<File | null>(null);
  const [past, setPast] = useState<MeterReset[] | string | null>(null);
  const field = (key: keyof typeof empty, label: string) => (
    <label className="form-field">
      {label}
      <input
        className="field"
        required
        value={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.value })}
      />
    </label>
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => {
      const photoKey = photo ? await api.uploadMeterPhoto(photo) : null;
      await api.resetMeter(nozzle.id, { ...form, photoKey });
    }, 'Meter reset recorded.').then((ok) => {
      if (!ok) return;
      setForm(empty);
      setPast(null);
    });
  };
  const showPast = () =>
    api.meterResets(nozzle.id).then(setPast, (error: unknown) => setPast(errorText(error)));
  return (
    <details className="add-form">
      <summary>Meter reset (now {nozzle.meterReading})</summary>
      <form onSubmit={submit} className="setup-form">
        {field('oldFinal', 'Final reading on the old meter')}
        {field('newStart', 'Starting reading on the new meter')}
        {field('reason', 'Reason')}
        <label className="form-field">
          Photo of the meter (optional)
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => setPhoto(event.target.files?.[0] ?? null)}
          />
        </label>
        <div className="form-row">
          <button type="submit" className="btn">
            Record meter reset
          </button>
          <button type="button" className="btn alt" onClick={() => void showPast()}>
            Show earlier resets
          </button>
        </div>
      </form>
      {typeof past === 'string' ? <p className="error-text">{past}</p> : null}
      {Array.isArray(past) ? (
        past.length === 0 ? (
          <p>No resets yet.</p>
        ) : (
          <ul className="counts resets">
            {past.map((reset) => (
              <li key={reset.id}>
                {formatLagos(reset.at)}: {reset.oldFinal} to {reset.newStart}, {reset.reason} (
                {reset.by ?? 'Unknown'})
                {reset.photoUrl ? (
                  <>
                    {' '}
                    <a href={reset.photoUrl} target="_blank" rel="noreferrer">
                      Photo
                    </a>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )
      ) : null}
    </details>
  );
}
