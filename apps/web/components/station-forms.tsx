'use client';

import { useState, type FormEvent } from 'react';
import { parseCalibrationCsv, type RowProblem } from '@dip-ledger/domain';
import {
  chartInput,
  chartText,
  parseLowLevel,
  quantity,
  toMilli,
  type FuelProduct,
  type NozzleInput,
  type Tank,
} from '../lib/setup';
import { api } from './api-client';
import { ProblemTable, type Act } from './useData';

// The forms of a station's tanks and pumps, shared by its page and the setup wizard (ONB-03).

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

export function NewTankForm({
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

export function TankForm({ tank, act }: { tank: Tank; act: Act }) {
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
export function ChartForm({ tank, act }: { tank: Tank; act: Act }) {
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

export function NozzleFields({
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

export const NO_NOZZLE: NozzleInput = { name: '', tankId: '', startingMeter: '' };

export function NewPumpForm({
  stationId,
  tanks,
  act,
}: {
  stationId: string;
  tanks: Tank[];
  act: Act;
}) {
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
