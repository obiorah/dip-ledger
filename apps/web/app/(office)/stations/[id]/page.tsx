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
import { PumpTable, TankTable } from '../../../../components/stations';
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
  const { data, act, message } = useData(fetcher);
  const [tankId, setTankId] = useState<string | null>(null);
  const [pumpId, setPumpId] = useState<string | null>(null);

  if (!data)
    return (
      <>
        <PageHead title="Station" />
        <Outcome message={message} />
      </>
    );
  const { station, tanks, pumps, mayEdit, maySetPumpService, fuel } = data;
  const tank = tanks.find((one) => one.id === tankId);
  const pump = pumps.find((one) => one.id === pumpId);
  const activeTanks = tanks.filter((one) => !one.archived);

  return (
    <>
      <p>
        <Link href="/stations">All stations</Link>
      </p>
      <PageHead
        title={`${station.name} (${station.code})${station.archived ? ' · archived' : ''}`}
      />
      <Outcome message={message} />

      <h2>Tanks</h2>
      <TankTable tanks={tanks} selectedId={tankId} onSelect={mayEdit ? setTankId : null} />
      {tank && mayEdit ? (
        <section key={tank.id} className="panel" aria-label={`Change ${tank.name}`}>
          <PanelTitle name={tank.name} onClose={() => setTankId(null)} />
          <TankForm tank={tank} act={act} />
          <ChartForm tank={tank} act={act} />
          <ArchiveButton
            what={tank}
            onToggle={(archived) =>
              act(
                () => api.updateTank(tank.id, { archived }),
                archived ? 'Tank archived.' : 'Tank is active again.',
              )
            }
          />
        </section>
      ) : null}
      {mayEdit ? (
        <details>
          <summary>Add a tank</summary>
          <NewTankForm stationId={id} products={fuel} act={act} />
        </details>
      ) : null}

      <h2>Pumps and nozzles</h2>
      <PumpTable
        pumps={pumps}
        tanks={tanks}
        selectedId={pumpId}
        actions={
          mayEdit || maySetPumpService
            ? (one) => (
                <button type="button" className="link" onClick={() => setPumpId(one.id)}>
                  Change
                </button>
              )
            : undefined
        }
      />
      {pump ? (
        <section key={pump.id} className="panel" aria-label={`Change ${pump.name}`}>
          <PanelTitle name={pump.name} onClose={() => setPumpId(null)} />
          {maySetPumpService ? <ServiceForm pump={pump} act={act} /> : null}
          {mayEdit ? <PumpForms pump={pump} tanks={activeTanks} act={act} /> : null}
        </section>
      ) : null}
      {mayEdit ? (
        <details>
          <summary>Add a pump</summary>
          {activeTanks.length === 0 ? (
            <p>Add a tank first: every nozzle draws from one.</p>
          ) : (
            <NewPumpForm stationId={id} tanks={activeTanks} act={act} />
          )}
        </details>
      ) : null}

      {mayEdit ? (
        <>
          <h2>Station details</h2>
          <StationForm
            station={station}
            submitLabel="Save details"
            onSubmit={(input) => void act(() => api.updateStation(id, input), 'Details saved.')}
          />
          <ArchiveButton
            what={station}
            onToggle={(archived) =>
              act(
                () => api.updateStation(id, { archived }),
                archived ? 'Station archived. Its records are kept.' : 'Station is active again.',
              )
            }
          />
        </>
      ) : (
        <p>
          {[station.address, station.lga, station.state].filter(Boolean).join(', ')}
          {station.nmdpraLicenceNo ? ` · NMDPRA licence ${station.nmdpraLicenceNo}` : ''}
        </p>
      )}
    </>
  );
}

function PanelTitle({ name, onClose }: { name: string; onClose: () => void }) {
  return (
    <h2>
      {name}
      <button type="button" className="link" onClick={onClose}>
        Close
      </button>
    </h2>
  );
}

/** SET-14: nothing is deleted. */
function ArchiveButton({
  what,
  onToggle,
}: {
  what: { name: string; archived: boolean };
  onToggle: (archived: boolean) => void;
}) {
  return (
    <div className="row">
      <button
        type="button"
        className={what.archived ? undefined : 'danger'}
        onClick={() => {
          if (what.archived || window.confirm(`Archive ${what.name}? Its records are kept.`))
            onToggle(!what.archived);
        }}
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
    <label>
      {label}
      <input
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
    <form onSubmit={submit} className="stack">
      <label>
        Product
        <select required value={productId} onChange={(event) => setProductId(event.target.value)}>
          <option value="">Choose a product…</option>
          {products.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
      </label>
      <TankFields form={form} unit={product?.unit ?? 'litre'} onChange={setForm} />
      <button type="submit">Add tank</button>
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
    <form onSubmit={submit} className="stack">
      <p className="muted">
        {tank.productName} · alert now: {lowLevelText(tank)}
      </p>
      <TankFields form={form} unit={tank.unit} onChange={setForm} />
      <button type="submit">Save tank</button>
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
    <form onSubmit={submit} className="stack" aria-label="Dip chart">
      <h3>Dip chart</h3>
      <label>
        One row per line: dip in mm, then {tank.unit}. Both must go up on every row.
        <textarea
          rows={8}
          className="mono"
          placeholder={'0,0\n100,1250\n200,2900'}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <label>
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
      <button type="submit">Save dip chart</button>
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
    <div className="row">
      <input
        aria-label="Nozzle name"
        placeholder="Nozzle, e.g. A"
        required
        value={value.name}
        onChange={(event) => onChange({ ...value, name: event.target.value })}
      />
      <select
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
    <form onSubmit={submit}>
      <div className="stack">
        <label>
          Pump name
          <input required value={name} onChange={(event) => setName(event.target.value)} />
        </label>
      </div>
      <p className="muted">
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
      <div className="row">
        <button type="button" className="link" onClick={() => setNozzles([...nozzles, NO_NOZZLE])}>
          Another nozzle
        </button>
        <button type="submit">Add pump</button>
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
    <form onSubmit={submit} className="row">
      {out ? null : (
        <input
          aria-label="Reason"
          placeholder="Reason, e.g. leaking hose"
          required
          maxLength={300}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      )}
      <button type="submit" className={out ? undefined : 'danger'}>
        {out ? 'Put back in service' : 'Take out of service'}
      </button>
    </form>
  );
}

function PumpForms({ pump, tanks, act }: { pump: Pump; tanks: Tank[]; act: Act }) {
  const [name, setName] = useState(pump.name);
  const [added, setAdded] = useState<NozzleInput>(NO_NOZZLE);
  return (
    <>
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          void act(() => api.updatePump(pump.id, { name }), 'Pump saved.');
        }}
      >
        <input
          aria-label="Pump name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit">Save name</button>
      </form>
      {pump.nozzles.map((nozzle) => (
        <NozzleForms key={nozzle.id} nozzle={nozzle} tanks={tanks} act={act} />
      ))}
      <h3>Add a nozzle</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void act(() => api.addNozzle(pump.id, added), 'Nozzle added.').then(
            (ok) => ok && setAdded(NO_NOZZLE),
          );
        }}
      >
        <NozzleFields value={added} tanks={tanks} onChange={setAdded} />
        <button type="submit">Add nozzle</button>
      </form>
      <ArchiveButton
        what={pump}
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

function NozzleForms({ nozzle, tanks, act }: { nozzle: Nozzle; tanks: Tank[]; act: Act }) {
  const [name, setName] = useState(nozzle.name);
  const [tankId, setTankId] = useState(nozzle.tankId);
  return (
    <>
      <h3>Nozzle {nozzle.name}</h3>
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          void act(() => api.updateNozzle(nozzle.id, { name, tankId }), 'Nozzle saved.');
        }}
      >
        <input
          aria-label="Nozzle name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <select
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
        <button type="submit">Save nozzle</button>
        <button
          type="button"
          className="link"
          onClick={() =>
            void act(
              () => api.updateNozzle(nozzle.id, { archived: !nozzle.archived }),
              nozzle.archived ? 'Nozzle is active again.' : 'Nozzle archived.',
            )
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
    <label>
      {label}
      <input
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
    <details>
      <summary>Meter reset (now {nozzle.meterReading})</summary>
      <form onSubmit={submit} className="stack">
        {field('oldFinal', 'Final reading on the old meter')}
        {field('newStart', 'Starting reading on the new meter')}
        {field('reason', 'Reason')}
        <label>
          Photo of the meter (optional)
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => setPhoto(event.target.files?.[0] ?? null)}
          />
        </label>
        <button type="submit">Record meter reset</button>
      </form>
      <button type="button" className="link" onClick={() => void showPast()}>
        Show earlier resets
      </button>
      {typeof past === 'string' ? <p className="error">{past}</p> : null}
      {Array.isArray(past) ? (
        past.length === 0 ? (
          <p>No resets yet.</p>
        ) : (
          <ul>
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
