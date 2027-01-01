'use client';

// WET-04 to WET-12: the parts of the Tanks and Deliveries pages, and the Tanks card on Home.
import { useState, type FormEvent } from 'react';
import type {
  DeliveryItem,
  ToleranceInput,
  ToleranceList,
  WetStockDay,
  WetStockDayTank,
  WetStockTrend,
} from '@dip-ledger/contracts';
import { formatNaira } from '@dip-ledger/domain';
import {
  bpText,
  claimInputOf,
  claimState,
  costInputOf,
  overridesOf,
  quantityText,
  tankStates,
  toleranceBpOf,
  trendDayText,
  trendGeometry,
  trendSummary,
  type TrendBar,
  unitText,
} from '../lib/wet-stock';
import { formatDay, formatLagos } from '../lib/time';
import { DipPhoto } from './shift-photos';
import { Card, Chip, DataTable, ErrorNote, Switch, type Column } from './ui';
import { errorText } from './useData';

function States({ tank }: { tank: Parameters<typeof tankStates>[0] }) {
  const states = tankStates(tank);
  if (states.length === 0) return null;
  return (
    <span className="chips">
      {states.map((state) => (
        <Chip key={state.words} tone={state.tone}>
          {state.words}
        </Chip>
      ))}
    </span>
  );
}

/** WET-08: every figure of a tank's day, in the order the PRD lists them. */
export function ReconciliationTable({ day }: { day: WetStockDay }) {
  const q = (pick: (tank: WetStockDayTank) => string | null) => (tank: WetStockDayTank) =>
    quantityText(pick(tank), tank.unit);
  const columns: Column<WetStockDayTank>[] = [
    {
      label: 'Tank',
      title: true,
      cell: (tank) => (
        <>
          <strong>{tank.tankName}</strong> <span className="muted">{tank.productName}</span>
        </>
      ),
    },
    {
      label: 'Opening dip',
      figure: true,
      cell: (tank) => (
        <>
          {quantityText(tank.openingMilli, tank.unit)}
          {tank.openingPhotoDipId ? (
            <DipPhoto dipId={tank.openingPhotoDipId} label="opening dip" />
          ) : null}
        </>
      ),
    },
    { label: 'Received', figure: true, cell: q((tank) => tank.receivedMilli) },
    { label: 'Meter sales', figure: true, cell: q((tank) => tank.meterSalesMilli) },
    { label: 'Pump tests', figure: true, cell: q((tank) => tank.pumpTestsMilli) },
    { label: 'Bulk sales', figure: true, cell: q((tank) => tank.bulkSalesMilli) },
    {
      label: 'Transfers',
      figure: true,
      cell: (tank) => (
        <>
          <span>In {quantityText(tank.transfersInMilli, tank.unit)}</span>
          <br />
          <span>Out {quantityText(tank.transfersOutMilli, tank.unit)}</span>
        </>
      ),
    },
    { label: 'Expected closing', figure: true, cell: q((tank) => tank.expectedClosingMilli) },
    {
      label: 'Closing dip',
      figure: true,
      cell: (tank) => (
        <>
          {quantityText(tank.closingMilli, tank.unit)}
          {tank.closingPhotoDipId ? (
            <DipPhoto dipId={tank.closingPhotoDipId} label="closing dip" />
          ) : null}
        </>
      ),
    },
    {
      label: 'Variance',
      figure: true,
      cell: (tank) =>
        tank.varianceMilli === null ? (
          ''
        ) : (
          <>
            {quantityText(tank.varianceMilli, tank.unit)}
            {tank.varianceBp !== null ? (
              <span className="muted"> {bpText(tank.varianceBp)}</span>
            ) : null}
          </>
        ),
    },
    {
      label: 'Status',
      cell: (tank) => (
        <>
          <States tank={tank} />
          <span className="sm muted"> Limit ±{bpText(tank.toleranceBp, false)}</span>
        </>
      ),
    },
  ];
  return (
    <DataTable
      caption={`Tanks on ${formatDay(day.tradingDay)}`}
      columns={columns}
      rows={day.tanks}
      rowKey={(tank) => tank.tankId}
      empty="This station has no tanks yet. Add them under Stations."
    />
  );
}

type TrendTank = WetStockTrend['tanks'][number];

const CHART_WIDTH = 600;
const CHART_HEIGHT = 160;
/** How far from the edge the gap in a cut bar sits. */
const CUT_FROM_EDGE = 6;

/** WET-12: a day with a gain or loss and nothing sold: a small arrow at the edge, pointing out of the plot. */
function noSalesPoints(bar: TrendBar): string {
  const left = bar.x;
  const right = bar.x + bar.width;
  const middle = bar.x + Math.floor(bar.width / 2);
  return bar.kind === 'gain'
    ? `${left},${bar.y + bar.height} ${right},${bar.y + bar.height} ${middle},${bar.y}`
    : `${left},${bar.y} ${right},${bar.y} ${middle},${bar.y + bar.height}`;
}

/**
 * WET-12: one tank's 30 days as columns of its variance as a share of sales, gains above zero and losses below,
 * with the limit lines dashed. Each column shows its day on hover and on focus; the table under it has every
 * figure, so nothing is only in the colour or the tooltip.
 */
export function TrendChart({ tank }: { tank: TrendTank }) {
  const geometry = trendGeometry(tank.days, tank.toleranceBp, CHART_WIDTH, CHART_HEIGHT);
  const [shown, setShown] = useState<number | null>(null);
  const [asTable, setAsTable] = useState<'chart' | 'table'>('chart');
  const slot = tank.days.length > 0 ? Math.floor(CHART_WIDTH / tank.days.length) : CHART_WIDTH;
  const summary = trendSummary(tank.days);
  const scale = bpText(geometry.scaleBp, false);
  const limit = bpText(tank.toleranceBp, false);
  const hovered = shown === null ? null : tank.days[shown];
  const first = tank.days[0];
  const last = tank.days[tank.days.length - 1];
  return (
    <div className="trend">
      <div className="trend-head">
        <h3>
          {tank.tankName} <span className="muted">{tank.productName}</span>
        </h3>
        <Switch
          label={`Show ${tank.tankName} as`}
          value={asTable}
          onChange={setAsTable}
          options={[
            { value: 'chart', label: 'Chart' },
            { value: 'table', label: 'Table' },
          ]}
        />
      </div>
      <p className="sm muted">{summary}</p>
      {asTable === 'table' ? (
        <TrendTable tank={tank} />
      ) : (
        <>
          <ul className="trend-legend sm" aria-hidden="true">
            <li>
              <span className="key gain" /> Gain
            </li>
            <li>
              <span className="key loss" /> Loss
            </li>
            <li>
              <span className="key limit" /> Limit ±{limit}
            </li>
            <li>
              <span className="key missing" /> Dip missing
            </li>
            {geometry.anyNoSales ? (
              <li>
                <span className="key no-sales" /> Nothing sold: litres only
              </li>
            ) : null}
            {geometry.anyCut ? (
              <li>
                <span className="key cut" /> Goes past ±{scale}
              </li>
            ) : null}
          </ul>
          <div className="trend-plot">
            <div className="trend-axis sm muted" aria-hidden="true">
              <span>+{scale}</span>
              <span>0%</span>
              <span>−{scale}</span>
            </div>
            <div className="trend-frame">
              <svg
                viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
                role="group"
                aria-label={`${tank.tankName}: loss and gain, ${summary}`}
              >
                <line
                  className="zero"
                  x1={0}
                  x2={CHART_WIDTH}
                  y1={geometry.zeroY}
                  y2={geometry.zeroY}
                />
                {geometry.bars.map((bar, i) => (
                  <g
                    key={bar.tradingDay}
                    tabIndex={0}
                    role="img"
                    aria-label={`${formatDay(bar.tradingDay)}: ${trendDayText(tank.days[i]!, tank.unit)}`}
                    onMouseEnter={() => setShown(i)}
                    onMouseLeave={() => setShown(null)}
                    onFocus={() => setShown(i)}
                    onBlur={() => setShown(null)}
                    className={shown === i ? 'col on' : 'col'}
                  >
                    {/* The hit area is the whole column, not only the painted bar. */}
                    <rect className="hit" x={i * slot} y={0} width={slot} height={CHART_HEIGHT} />
                    {bar.mark === 'no-sales' ? (
                      <polygon
                        className={`bar ${bar.kind} no-sales${bar.final ? '' : ' not-final'}`}
                        points={noSalesPoints(bar)}
                      />
                    ) : bar.height > 0 ? (
                      <rect
                        className={`bar ${bar.kind}${bar.final ? '' : ' not-final'}`}
                        x={bar.x}
                        y={bar.y}
                        width={bar.width}
                        height={bar.height}
                        rx={bar.kind === 'missing' ? 1 : 0}
                      />
                    ) : null}
                    {bar.mark === 'cut' ? (
                      // A gap across the bar near the edge: the bar goes further than the axis.
                      <rect
                        className="cut"
                        x={bar.x - 1}
                        y={bar.kind === 'gain' ? CUT_FROM_EDGE : CHART_HEIGHT - CUT_FROM_EDGE - 3}
                        width={bar.width + 2}
                        height={3}
                      />
                    ) : null}
                  </g>
                ))}
                {/* The limit lines go over the bars. */}
                <line
                  className="limit"
                  x1={0}
                  x2={CHART_WIDTH}
                  y1={geometry.limitUpY}
                  y2={geometry.limitUpY}
                />
                <line
                  className="limit"
                  x1={0}
                  x2={CHART_WIDTH}
                  y1={geometry.limitDownY}
                  y2={geometry.limitDownY}
                />
              </svg>
              {hovered ? (
                <div
                  className="trend-tip sm"
                  style={{ left: `${(((shown ?? 0) + 0.5) * 100) / tank.days.length}%` }}
                  aria-hidden="true"
                >
                  <strong>{trendDayText(hovered, tank.unit)}</strong>
                  <span className="muted">{formatDay(hovered.tradingDay)}</span>
                </div>
              ) : null}
            </div>
          </div>
          {first && last ? (
            <div className="trend-days sm muted" aria-hidden="true">
              <span>{formatDay(first.tradingDay)}</span>
              <span>{formatDay(last.tradingDay)}</span>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

/** WET-12: the trend as a table, newest first: the chart's data without the chart. */
export function TrendTable({ tank }: { tank: TrendTank }) {
  const days = [...tank.days].reverse();
  return (
    <DataTable
      caption={`${tank.tankName}: the last ${tank.days.length} days`}
      columns={[
        { label: 'Day', title: true, cell: (day) => formatDay(day.tradingDay) },
        {
          label: 'Variance',
          figure: true,
          cell: (day) => quantityText(day.varianceMilli, tank.unit),
        },
        { label: 'Of sales', figure: true, cell: (day) => bpText(day.varianceBp) },
        {
          label: 'Status',
          cell: (day) => (
            <States
              tank={{
                status: day.status,
                missing: day.status === null ? ['closing_dip'] : [],
                waitingShifts: 0,
                final: day.final,
              }}
            />
          ),
        },
        { label: 'Final', cell: (day) => (day.final ? 'Yes' : 'Not yet') },
      ]}
      rows={days}
      rowKey={(day) => day.tradingDay}
      empty="No days yet."
    />
  );
}

/** WET-09: each fuel's tolerance in the business and each tank's own, with a form to change one. */
export function TolerancesCard({
  list,
  tanks,
  onSave,
}: {
  list: ToleranceList;
  /** The station's tanks, for a tank's own tolerance. */
  tanks: readonly Pick<WetStockDayTank, 'tankId' | 'tankName' | 'productId'>[];
  onSave: (input: ToleranceInput) => Promise<boolean>;
}) {
  const [productId, setProductId] = useState(list.products[0]?.productId ?? '');
  const [tankId, setTankId] = useState('');
  const [percent, setPercent] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const productTanks = tanks.filter((tank) => tank.productId === productId);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    const toleranceBp = toleranceBpOf(percent);
    if (toleranceBp === null) {
      setProblem('Type a tolerance above 0% and at most 100%, such as 0.5.');
      return;
    }
    void onSave({ productId, tankId: tankId || null, toleranceBp }).then((done) => {
      if (done) setPercent('');
    });
  };
  return (
    <Card
      title="Tolerances"
      sub="A day within the tolerance is fine; beyond it, the tank shows a gain or a loss. A tank’s own tolerance comes before its fuel’s."
    >
      <DataTable
        caption="Tolerances"
        columns={[
          { label: 'Fuel', title: true, cell: (row) => row.productName },
          {
            label: 'Tolerance',
            figure: true,
            cell: (row) =>
              `${bpText(row.toleranceBp, false)}${row.source === 'default' ? ' (default)' : ''}`,
          },
          {
            label: 'Tanks with their own',
            cell: (row) =>
              overridesOf(list, row.productId)
                .map(
                  (tank) =>
                    `${tank.stationName} ${tank.tankName}: ${bpText(tank.toleranceBp, false)}`,
                )
                .join('; '),
          },
        ]}
        rows={list.products}
        rowKey={(row) => row.productId}
        empty="No fuel yet. Add fuels under Products."
      />
      {list.products.length > 0 ? (
        <>
          {problem ? (
            <ErrorNote>
              <p>{problem}</p>
            </ErrorNote>
          ) : null}
          <form onSubmit={submit} className="limits limits-text">
            <label>
              Fuel
              <select
                className="field"
                value={productId}
                onChange={(event) => {
                  setProductId(event.target.value);
                  setTankId('');
                }}
              >
                {list.products.map((each) => (
                  <option key={each.productId} value={each.productId}>
                    {each.productName}
                  </option>
                ))}
              </select>
            </label>
            <label>
              For
              <select
                className="field"
                value={tankId}
                onChange={(event) => setTankId(event.target.value)}
              >
                <option value="">Every tank of this fuel</option>
                {productTanks.map((tank) => (
                  <option key={tank.tankId} value={tank.tankId}>
                    {tank.tankName} only
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tolerance (%)
              <input
                className="field num"
                inputMode="decimal"
                required
                value={percent}
                onChange={(event) => setPercent(event.target.value)}
              />
            </label>
            <button type="submit" className="btn">
              Save tolerance
            </button>
          </form>
        </>
      ) : null}
    </Card>
  );
}

/** WET-03 to WET-06, WET-11: a station's deliveries, with Manage for whoever completes costs and claims. */
export function DeliveryTable({
  deliveries,
  seesCosts,
  onManage,
  selected,
  empty = 'No delivery in these days. The station app records them as the truck discharges.',
}: {
  deliveries: readonly DeliveryItem[];
  empty?: string;
  seesCosts: boolean;
  onManage: ((delivery: DeliveryItem) => void) | null;
  selected: string | null;
}) {
  const columns: Column<DeliveryItem>[] = [
    {
      label: 'Delivery',
      title: true,
      cell: (row) => (
        <>
          <strong>{row.productName}</strong> <span className="muted">Waybill {row.waybillNo}</span>
        </>
      ),
    },
    { label: 'Day', cell: (row) => formatDay(row.tradingDay) },
    { label: 'Supplier', cell: (row) => `${row.supplier}, ${row.depot}` },
    { label: 'Waybill', figure: true, cell: (row) => quantityText(row.waybillMilli, 'litre') },
    { label: 'Received', figure: true, cell: (row) => quantityText(row.receivedMilli, 'litre') },
    {
      label: 'Short',
      figure: true,
      cell: (row) => (BigInt(row.shortMilli) > 0n ? quantityText(row.shortMilli, 'litre') : ''),
    },
    {
      label: 'Claim',
      cell: (row) =>
        row.claim ? (
          <Chip tone={claimState(row.claim).tone}>{claimState(row.claim).words}</Chip>
        ) : (
          ''
        ),
    },
  ];
  if (seesCosts) {
    columns.push({
      label: 'Cost',
      figure: true,
      cell: (row) =>
        row.cost?.costMissing ? (
          <Chip tone="wait">Cost missing</Chip>
        ) : row.cost?.latest ? (
          `₦${formatNaira(BigInt(row.cost.latest.landedKobo))}`
        ) : (
          ''
        ),
    });
  }
  if (onManage) {
    columns.push({
      label: 'Manage',
      action: true,
      cell: (row) => (
        <button type="button" className="btn alt" onClick={() => onManage(row)}>
          Manage
        </button>
      ),
    });
  }
  return (
    <DataTable
      caption="Deliveries"
      columns={columns}
      rows={deliveries}
      rowKey={(row) => row.id}
      empty={empty}
      selected={(row) => row.id === selected}
    />
  );
}

/** WET-03 to WET-06: one delivery's details, its cost and its claim. Opens under the table (README section 8). */
export function DeliveryCard({
  delivery,
  seesCosts,
  mayManage,
  onCost,
  onClaim,
  onClose,
}: {
  delivery: DeliveryItem;
  seesCosts: boolean;
  mayManage: boolean;
  onCost: (input: ReturnType<typeof costInputOf>) => Promise<boolean>;
  onClaim: (claimId: string, input: ReturnType<typeof claimInputOf>) => Promise<boolean>;
  onClose: () => void;
}) {
  return (
    <Card
      focus
      title={`${delivery.productName}, waybill ${delivery.waybillNo}`}
      sub={`${delivery.supplier}, ${delivery.depot}. Discharged ${formatLagos(delivery.dischargeStartedAt)} to ${formatLagos(delivery.dischargeEndedAt)}.`}
      actions={
        <button type="button" className="btn alt" onClick={onClose}>
          Close
        </button>
      }
    >
      <dl className="facts">
        <div>
          <dt className="muted">Truck and driver</dt>
          <dd>
            {delivery.truckNo}, {delivery.driverName}
          </dd>
        </div>
        <div>
          <dt className="muted">Seals</dt>
          <dd>{delivery.sealNumbers ?? 'None'}</dd>
        </div>
        <div>
          <dt className="muted">Received by</dt>
          <dd>{delivery.receivedBy ?? 'Not known'}</dd>
        </div>
        {delivery.tanks.map((tank) => (
          <div key={tank.tankId}>
            <dt className="muted">{tank.tankName}</dt>
            <dd className="num">
              {quantityText(tank.receivedMilli, 'litre')} received
              {BigInt(tank.soldDuringMilli) > 0n
                ? `, with ${quantityText(tank.soldDuringMilli, 'litre')} sold during the discharge`
                : ''}
            </dd>
          </div>
        ))}
        {delivery.claim ? (
          <div>
            <dt className="muted">Claim</dt>
            <dd>
              {claimState(delivery.claim).words}: {quantityText(delivery.claim.shortMilli, 'litre')}{' '}
              short. {delivery.claim.note}
              {delivery.claim.amountKobo
                ? ` Settled for ₦${formatNaira(BigInt(delivery.claim.amountKobo))}.`
                : ''}
              {delivery.claim.decisionNote ? ` ${delivery.claim.decisionNote}` : ''}
            </dd>
          </div>
        ) : null}
        {seesCosts && delivery.cost ? (
          <div>
            <dt className="muted">Cost</dt>
            <dd className={delivery.cost.latest ? 'num' : undefined}>
              {delivery.cost.latest
                ? `₦${formatNaira(BigInt(delivery.cost.latest.landedKobo))} landed, entered ${formatLagos(delivery.cost.latest.enteredAt)}`
                : 'Cost missing: the average uses the last known cost.'}
              {delivery.cost.averageAfterMillikobo
                ? `. Average after this delivery ₦${formatNaira(BigInt(delivery.cost.averageAfterMillikobo) / 1000n)} per ${unitText('litre')}.`
                : ''}
            </dd>
          </div>
        ) : null}
      </dl>
      {mayManage && seesCosts ? <CostForm onSave={onCost} /> : null}
      {mayManage && delivery.claim?.status === 'open' ? (
        <ClaimForm onSave={(input) => onClaim(delivery.claim!.id, input)} />
      ) : null}
    </Card>
  );
}

function CostForm({
  onSave,
}: {
  onSave: (input: ReturnType<typeof costInputOf>) => Promise<boolean>;
}) {
  const empty = { perUnit: '', freight: '', other: '', note: '' };
  const [form, setForm] = useState(empty);
  const [problem, setProblem] = useState<string | null>(null);
  const field = (key: keyof typeof empty, label: string, mode: 'decimal' | 'text' = 'decimal') => (
    <label>
      {label}
      <input
        className={mode === 'decimal' ? 'field num' : 'field'}
        inputMode={mode}
        required={key === 'perUnit'}
        value={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.value })}
      />
    </label>
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: ReturnType<typeof costInputOf>;
    try {
      input = costInputOf(form);
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    void onSave(input).then((done) => {
      if (done) setForm(empty);
    });
  };
  return (
    <>
      <h3 className="form-title">Enter the cost</h3>
      <p className="sm muted">
        A new entry; the one before stays in the audit log. Later averages are worked out again.
      </p>
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      <form onSubmit={submit} className="limits">
        {field('perUnit', 'Product cost per litre (₦)')}
        {field('freight', 'Freight (₦)')}
        {field('other', 'Other costs (₦)')}
        {field('note', 'Note', 'text')}
        <button type="submit" className="btn">
          Save cost
        </button>
      </form>
    </>
  );
}

function ClaimForm({
  onSave,
}: {
  onSave: (input: ReturnType<typeof claimInputOf>) => Promise<boolean>;
}) {
  const [status, setStatus] = useState<'settled' | 'written_off'>('settled');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: ReturnType<typeof claimInputOf>;
    try {
      input = claimInputOf({ status, amount, note });
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    void onSave(input);
  };
  return (
    <>
      <h3 className="form-title">Close the claim</h3>
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      <form onSubmit={submit} className="limits">
        <Switch
          label="Outcome"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'settled', label: 'Settled' },
            { value: 'written_off', label: 'Written off' },
          ]}
        />
        {status === 'settled' ? (
          <label>
            Paid or credited (₦)
            <input
              className="field num"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
        ) : null}
        <label>
          Note
          <input
            className="field"
            required
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <button type="submit" className="btn">
          {status === 'settled' ? 'Mark settled' : 'Write off'}
        </button>
      </form>
    </>
  );
}

/** WET-07, WET-08 on Home: litres in each tank by the books today, and yesterday's result. */
export interface TankToday {
  stationId: string;
  stationName: string;
  tank: WetStockDayTank;
  yesterday: WetStockTrend['tanks'][number]['days'][number] | null;
}

export function TanksTodayTable({
  rows,
  several,
}: {
  rows: readonly TankToday[];
  several: boolean;
}) {
  const columns: Column<TankToday>[] = [
    {
      label: 'Tank',
      title: true,
      cell: (row) => (
        <>
          <strong>{row.tank.tankName}</strong> <span className="muted">{row.tank.productName}</span>
        </>
      ),
    },
  ];
  if (several) columns.push({ label: 'Station', cell: (row) => row.stationName });
  columns.push(
    {
      label: 'In the tank (books)',
      figure: true,
      cell: (row) =>
        row.tank.expectedClosingMilli === null ? (
          <Chip tone="wait">Opening dip missing</Chip>
        ) : (
          quantityText(row.tank.expectedClosingMilli, row.tank.unit)
        ),
    },
    {
      label: 'Yesterday',
      cell: (row) =>
        !row.yesterday ? (
          ''
        ) : (
          <States
            tank={{
              status: row.yesterday.status,
              missing: row.yesterday.status === null ? ['closing_dip'] : [],
              waitingShifts: 0,
              final: row.yesterday.final,
            }}
          />
        ),
    },
    {
      label: 'Yesterday’s variance',
      figure: true,
      cell: (row) =>
        row.yesterday?.varianceMilli
          ? `${quantityText(row.yesterday.varianceMilli, row.tank.unit)} ${bpText(row.yesterday.varianceBp)}`
          : '',
    },
  );
  return (
    <DataTable
      caption="Tanks"
      columns={columns}
      rows={rows}
      rowKey={(row) => row.tank.tankId}
      empty="No tank yet. Add tanks under Stations."
    />
  );
}
