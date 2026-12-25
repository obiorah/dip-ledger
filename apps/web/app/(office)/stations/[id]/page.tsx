'use client';

import Link from 'next/link';
import { use, useCallback, useState, type FormEvent } from 'react';
import { parseCalibrationCsv, type RowProblem } from '@dip-ledger/domain';
import {
  chartInput,
  chartText,
  lowLevelText,
  parseLowLevel,
  quantity,
  toMilli,
  type FuelProduct,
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
import { pumpStatus, PumpTable, TankTable } from '../../../../components/stations';
import { Card, Chip, LoadError, Loading } from '../../../../components/ui';
import {
  errorText,
  Outcome,
  ProblemTable,
  useData,
  type Act,
} from '../../../../components/useData';

/** SET-01, SET-03 to SET-06, SET-14: one station: details, tanks, pumps and nozzles. */
export default function StationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const fetcher = useCallback(async () => {
    const [setup, fuel] = await Promise.all([api.stationSetup(id), api.fuelProducts()]);
    return { ...setup, fuel: fuel.products.filter((product) => !product.archived) };
  }, [id]);
  const { data, act, message, loadFailed, reload } = useData(fetcher);
  const [tankId, setTankId] = useState<string | null>(null);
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
  const { station, tanks, pumps, mayEdit, maySetPumpService, fuel } = data;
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
        <Card title="Tanks">
          <TankTable tanks={tanks} selectedId={tankId} onSelect={mayEdit ? setTankId : null} />
          {mayEdit ? (
            <details className="add-form">
              <summary>Add a tank</summary>
              <NewTankForm stationId={id} products={fuel} act={act} />
            </details>
          ) : null}
        </Card>
        {tank && mayEdit ? (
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
              mayEdit || maySetPumpService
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
          {mayEdit ? (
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
            {mayEdit ? <PumpForms pump={pump} tanks={activeTanks} act={act} ask={ask} /> : null}
          </Card>
        ) : null}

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

// ---- SET-03: tanks

interface TankText {
  name: string;
  capacity: string;
  lowLevel: string;
  deadStock: string;
}

function TankFields({
  form,
  unit,
  onChange,
}: {
  form: TankText;
  unit: string;
  onChange: (form: TankText) => void;
}) {
  const field = (key: keyof TankText, label: string, required: boolean) => (
    <label className="form-field">
      {label}
      <input
        className="field"
        value={form[key]}
        required={required}
        onChange={(event) => onChange({ ...form, [key]: event.target.value })}
      />
    </label>
  );
  return (
    <>
      {field('name', 'Name', true)}
      {field('capacity', `Capacity (${unit})`, true)}
      {field('lowLevel', `Low-level alert: an amount, or a share such as 10% (optional)`, false)}
      {field('deadStock', `Dead stock that can't be pumped (${unit})`, false)}
    </>
  );
}

const tankInput = (form: TankText) => ({
  name: form.name,
  capacityMilli: toMilli(form.capacity, 'Capacity'),
  lowLevel: parseLowLevel(form.lowLevel),
  deadStockMilli: toMilli(form.deadStock || '0', 'Dead stock'),
});

function NewTankForm({
  stationId,
  products,
  act,
}: {
  stationId: string;
  products: FuelProduct[];
  act: Act;
}) {
  const empty = { name: '', capacity: '', lowLevel: '', deadStock: '' };
  const [form, setForm] = useState<TankText>(empty);
  const [productId, setProductId] = useState('');
  const product = products.find((one) => one.id === productId);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(
      async () => api.createTank(stationId, { ...tankInput(form), productId }),
      'Tank added. Add its dip chart next.',
    ).then((ok) => ok && setForm(empty));
  };
  return (
    <form onSubmit={submit} className="setup-form">
      <label className="form-field">
        Product
        <select
          className="field"
          required
          value={productId}
          onChange={(event) => setProductId(event.target.value)}
        >
          <option value="">Choose a product…</option>
          {products.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
      </label>
      <TankFields form={form} unit={product?.unit ?? 'litre'} onChange={setForm} />
      <div className="form-row">
        <button type="submit" className="btn">
          Add tank
        </button>
      </div>
    </form>
  );
}

function TankForm({ tank, act }: { tank: Tank; act: Act }) {
  const [form, setForm] = useState<TankText>({
    name: tank.name,
    capacity: quantity(tank.capacityMilli),
    lowLevel:
      tank.lowLevelMilli !== null
        ? quantity(tank.lowLevelMilli)
        : tank.lowLevelPercent !== null
          ? `${tank.lowLevelPercent}%`
          : '',
    deadStock: quantity(tank.deadStockMilli),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => api.updateTank(tank.id, tankInput(form)), 'Tank saved.');
  };
  return (
    <form onSubmit={submit} className="setup-form">
      <TankFields form={form} unit={tank.unit} onChange={setForm} />
      <div className="form-row">
        <button type="submit" className="btn">
          Save tank
        </button>
      </div>
    </form>
  );
}

/** SET-03: the dip chart, typed, pasted or read from a CSV file. Errors show by row before saving. */
function ChartForm({ tank, act }: { tank: Tank; act: Act }) {
  const [text, setText] = useState(chartText(tank.calibration));
  const [problems, setProblems] = useState<RowProblem[]>([]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const chart = parseCalibrationCsv(text);
    setProblems(chart.problems);
    if (chart.problems.length > 0) return;
    void act(() => api.setCalibration(tank.id, chartInput(chart.rows)), 'Dip chart saved.');
  };
  return (
    <form onSubmit={submit} className="setup-form" aria-label="Dip chart">
      <h3>Dip chart</h3>
      <label className="form-field">
        One row per line: dip in mm, then {tank.unit}. Both must go up on every row.
        <textarea
          rows={8}
          className="field mono"
          placeholder={'0,0\n100,1250\n200,2900'}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <label className="form-field">
        Or choose a CSV file with the same two columns
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void file.text().then(setText);
          }}
        />
      </label>
      <ProblemTable problems={problems} />
      <div className="form-row">
        <button type="submit" className="btn">
          Save dip chart
        </button>
      </div>
    </form>
  );
}

// ---- SET-04 to SET-06: pumps and nozzles

function NozzleFields({
  value,
  tanks,
  onChange,
}: {
  value: NozzleInput;
  tanks: Tank[];
  onChange: (value: NozzleInput) => void;
}) {
  return (
    <div className="form-pair">
      <input
        className="field"
        aria-label="Nozzle name"
        placeholder="Nozzle, e.g. A"
        required
        value={value.name}
        onChange={(event) => onChange({ ...value, name: event.target.value })}
      />
      <select
        className="field"
        aria-label="Tank"
        required
        value={value.tankId}
        onChange={(event) => onChange({ ...value, tankId: event.target.value })}
      >
        <option value="">Draws from…</option>
        {tanks.map((tank) => (
          <option key={tank.id} value={tank.id}>
            {tank.name} ({tank.productName})
          </option>
        ))}
      </select>
      <input
        className="field"
        aria-label="Starting meter"
        placeholder="Starting meter"
        inputMode="decimal"
        required
        value={value.startingMeter}
        onChange={(event) => onChange({ ...value, startingMeter: event.target.value })}
      />
    </div>
  );
}

const NO_NOZZLE: NozzleInput = { name: '', tankId: '', startingMeter: '' };

function NewPumpForm({ stationId, tanks, act }: { stationId: string; tanks: Tank[]; act: Act }) {
  const [name, setName] = useState('');
  const [nozzles, setNozzles] = useState<NozzleInput[]>([NO_NOZZLE]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void act(() => api.createPump(stationId, { name, nozzles }), 'Pump added.').then((ok) => {
      if (!ok) return;
      setName('');
      setNozzles([NO_NOZZLE]);
    });
  };
  return (
    <form onSubmit={submit} className="setup-form">
      <label className="form-field">
        Pump name
        <input
          className="field"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <p className="muted sm">
        The starting meter is set once. After that only a meter reset changes it.
      </p>
      {nozzles.map((nozzle, i) => (
        <NozzleFields
          key={i}
          value={nozzle}
          tanks={tanks}
          onChange={(next) => setNozzles(nozzles.map((one, j) => (i === j ? next : one)))}
        />
      ))}
      <div className="form-row">
        <button
          type="button"
          className="btn alt"
          onClick={() => setNozzles([...nozzles, NO_NOZZLE])}
        >
          Another nozzle
        </button>
        <button type="submit" className="btn">
          Add pump
        </button>
      </div>
    </form>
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
