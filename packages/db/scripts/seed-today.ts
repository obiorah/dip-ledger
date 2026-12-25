// pnpm db:seed --today: a demo day at Sunrise Ikeja. It runs on its own, never with the normal seed or a --demo
// seed, and only against a local database and a local API, which must be running (pnpm dev or pnpm demo:start).
//
// It adds shifts to the station's current trading day the way the phone does: each attendant signs in on the
// Ikeja forecourt tablet (POST /device/sign-in) and their records go up through POST /sync/upload, so every
// figure, check and notification comes from the same services as a real day. All times have already passed.
//
//   Halima Sani    closed, cash as expected (PMS and AGO)
//   Musa Ibrahim   closed short within the manager's limit; opened 12.5 L above the last closing meter (PMS)
//   Chidi Okeke    closed short above the manager's limit, for the owner (PMS and AGO)
//   Emeka Obi      open since last night, the trading day before (PMS)
//   Funke Adebayo  open now (PMS)
//   POS 1          the day's card terminal total, ₦12,000 below the card sales of the closed shifts
//
// Running it again on the same trading day adds nothing. It never changes or removes anything already there:
// shifts of earlier days, and their nozzles, are left as they are. When too few nozzles are free for the day
// (earlier shifts still hold them), it adds a pump with a PMS and an AGO nozzle.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { APP_VERSION_HEADER } from '@dip-ledger/contracts';
import {
  meterReadingToMl,
  priceInForce,
  tradingDayBounds,
  tradingDayOf,
  uuidv7,
} from '@dip-ledger/domain';
import { requireEnv } from '../src/env.js';
import type { TenantDatabase, TenantTx } from '../src/tenant.js';
import type { Business, Person } from './seed-demo.js';
import { seedPerson } from './seed-people.js';

const id = (n: number) => `5eed0000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const TENANT = id(100);
const IKEJA = id(101);
const DEVICE_CREDENTIAL = `${TENANT}.${id(110)}.demo-device-secret-sunrise`;
const MINUTE = 60_000;
/** When Sunrise's demo data begins: its prices are effective from then too (seed-setup.ts). */
const SINCE = '2026-12-01T05:00:00Z';

const attendant = (n: number, name: string, pin: string): Person => ({
  id: id(n),
  name,
  email: null,
  staffNumber: n.toString().padStart(4, '0'),
  pin,
  roles: [{ role: 'pump_attendant', station: 'ikeja' }],
  // DEV-03: the API checks the roles held when each record was made, and the day's records are dated earlier.
  since: SINCE,
});
const musa = attendant(3, 'Musa Ibrahim', '1234');
const halima = attendant(11, 'Halima Sani', '1111');
const chidi = attendant(12, 'Chidi Okeke', '2222');
const emeka = attendant(13, 'Emeka Obi', '3333');
const funke = attendant(14, 'Funke Adebayo', '4444');
/** SHF-13: a manager enters the card terminal totals. From seed.ts. */
const tunde: Person = { ...attendant(2, 'Tunde Bakare', '2468'), roles: [] };
const sunrise: Pick<Business, 'id' | 'stations' | 'people'> = {
  id: TENANT,
  stations: { ikeja: IKEJA },
  people: [],
};

interface Nozzle {
  id: string;
  label: string;
  productId: string;
  preset: 'PMS' | 'AGO';
  meterMl: bigint;
}
interface Price {
  productId: string;
  stationId: string | null;
  priceKobo: bigint;
  effectiveAt: Date;
  endsAt: Date | null;
}
interface Entry {
  table: string;
  at: Date;
  data: Record<string, string>;
  /** The record's id, when a later entry refers to it. */
  id?: string;
}

const litres = (n: number) => BigInt(n) * 1000n;
const naira = (n: number) => BigInt(n) * 100n;
/** A meter reading as the phone sends it: litres with two decimals. */
const meterText = (ml: bigint) =>
  `${ml / 1000n}.${((ml % 1000n) / 10n).toString().padStart(2, '0')}`;

function local(url: string, name: string) {
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host))
    throw new Error(
      `${name} is not local (${host}). pnpm db:seed --today runs on a local stack only.`,
    );
}

export async function seedToday(db: TenantDatabase): Promise<void> {
  const apiUrl = requireEnv('API_URL');
  local(requireEnv('DATABASE_URL'), 'DATABASE_URL');
  local(apiUrl, 'API_URL');
  const now = new Date();
  const scope = { tenantId: TENANT, userId: null };

  const plan = await db.withTenant(scope, async (tx) => {
    const [tenant] = (
      await tx.execute<{ start: string; tier1: string; tier2: string }>(sql`
        SELECT trading_day_start::text AS start, variance_tier1_kobo::text AS tier1,
               variance_tier2_kobo::text AS tier2
          FROM tenants WHERE id = ${TENANT}`)
    ).rows;
    if (!tenant) throw new Error('Sunrise Fuels is not seeded. Run pnpm db:seed first.');
    const day = tradingDayOf(now, tenant.start);
    const { from } = tradingDayBounds(day, tenant.start);
    // Each step is looked for on its own, so a run that stopped part way goes on from where it stopped.
    const shiftOf = async (person: Person, tradingDay: string) =>
      (
        await tx.execute(sql`
          SELECT 1 FROM shifts WHERE station_id = ${IKEJA} AND attendant_id = ${person.id}
             AND trading_day = ${tradingDay} LIMIT 1`)
      ).rows.length > 0;
    const done = {
      lastNight: await shiftOf(
        emeka,
        tradingDayOf(new Date(from.getTime() - MINUTE), tenant.start),
      ),
      first: await shiftOf(halima, day),
      second: await shiftOf(musa, day),
      third: await shiftOf(chidi, day),
      terminal:
        (
          await tx.execute(sql`
            SELECT 1 FROM terminal_totals WHERE station_id = ${IKEJA} AND trading_day = ${day}
               AND label = 'POS 1' AND shift_id IS NULL LIMIT 1`)
        ).rows.length > 0,
      now: await shiftOf(funke, day),
    };
    if (Object.values(done).every(Boolean)) return { day, finished: true as const };
    if (now.getTime() - from.getTime() < 60 * MINUTE)
      throw new Error(`The trading day ${day} began less than an hour ago. Run it again later.`);
    for (const person of [halima, chidi, emeka, funke]) await seedPerson(tx, sunrise, person, '');
    const daytime = !(done.first && done.second && done.third && done.now);
    return {
      day,
      finished: false as const,
      done,
      from,
      tier1: BigInt(tenant.tier1),
      tier2: BigInt(tenant.tier2),
      nozzles: await freeNozzles(tx, {
        pms: (done.lastNight ? 0 : 1) + (daytime ? 1 : 0),
        ago: !(done.first && done.third),
      }),
      prices: await pricesOf(tx),
    };
  });
  if (plan.finished) {
    console.log(`Sunrise Ikeja already has its demo shifts for ${plan.day}. Nothing added.`);
    return;
  }

  const { day, done, from, nozzles, prices } = plan;
  const pms = nozzles.filter((nozzle) => nozzle.preset === 'PMS');
  // Unused when the steps that need them are done.
  const ago = nozzles.find((nozzle) => nozzle.preset === 'AGO') ?? pms[0]!;
  const main = pms[0]!;
  const overnight = (done.lastNight ? pms[0] : pms.at(-1))!;
  const meters = new Map(nozzles.map((nozzle) => [nozzle.id, nozzle.meterMl]));
  const priceOf = (nozzle: Nozzle, at: Date) => {
    const price = priceInForce(prices, nozzle.productId, IKEJA, at);
    if (!price) throw new Error(`${nozzle.label} has no price at ${at.toISOString()}.`);
    return price.priceKobo;
  };
  // Times that have passed: the day so far, from its start to five minutes ago, in fractions.
  const span = now.getTime() - 5 * MINUTE - from.getTime();
  const at = (fraction: number) => new Date(from.getTime() + Math.round(span * fraction));
  const before = (minutes: number) => new Date(from.getTime() - minutes * MINUTE);

  const opening = (
    person: Person,
    time: Date,
    held: Nozzle[],
    mode: 'totals' | 'per_transaction',
    aboveMl = 0n,
  ): Entry => {
    const list = held.map((nozzle) => {
      const previous = meters.get(nozzle.id)!;
      const opened = previous + aboveMl;
      meters.set(nozzle.id, opened);
      return {
        nozzle_id: nozzle.id,
        previous_meter: meterText(previous),
        opening_meter: meterText(opened),
        // BR-SHF-03: whoever types another reading than the one shown says why.
        ...(aboveMl > 0n ? { reason: 'sold_between_shifts' } : {}),
      };
    });
    return {
      table: 'shifts',
      at: time,
      id: recordId(time),
      data: { attendant_id: person.id, mode, nozzles: JSON.stringify(list) },
    };
  };
  /** A totals-mode closing: what each nozzle sold, the card and transfer totals, and the cash off by `differenceKobo`. */
  const closing = (
    shift: Entry,
    time: Date,
    sold: [Nozzle, bigint][],
    card: bigint,
    transfer: bigint,
    differenceKobo: bigint,
  ): Entry => {
    let expectedSales = 0n;
    for (const [nozzle, ml] of sold) {
      if (priceOf(nozzle, shift.at) !== priceOf(nozzle, time))
        throw new Error(
          `The price of ${nozzle.label} changes during the day. Run it on another day.`,
        );
      expectedSales += (ml * priceOf(nozzle, time)) / 1000n;
      meters.set(nozzle.id, meters.get(nozzle.id)! + ml);
    }
    const expectedCash = expectedSales - card - transfer;
    if (expectedCash + differenceKobo < 0n)
      throw new Error('The prices are too low for this demo day.');
    return {
      table: 'shift_closings',
      at: time,
      data: {
        shift_id: shift.id!,
        nozzles: JSON.stringify(
          sold.map(([nozzle]) => ({
            nozzle_id: nozzle.id,
            closing_meter: meterText(meters.get(nozzle.id)!),
          })),
        ),
        card_kobo: card.toString(),
        transfer_kobo: transfer.toString(),
        declared_cash_kobo: (expectedCash + differenceKobo).toString(),
        expected_cash_kobo: expectedCash.toString(),
      },
    };
  };
  const sale = (shift: Entry, nozzle: Nozzle, time: Date, ml: bigint, method: string): Entry => {
    const price = priceOf(nozzle, time);
    return {
      table: 'fuel_sales',
      at: time,
      data: {
        shift_id: shift.id!,
        nozzle_id: nozzle.id,
        entered_as: 'litres',
        quantity_milli: ml.toString(),
        unit_price_kobo: price.toString(),
        amount_kobo: ((ml * price) / 1000n).toString(),
        method,
      },
    };
  };

  // BR-SHF-08: one shortage the manager accepts, one only the owner can.
  const withinLimit =
    plan.tier1 < naira(6_500) && naira(6_500) <= plan.tier2 ? naira(6_500) : plan.tier2;
  const aboveLimit =
    plan.tier2 + naira(5_000) > naira(15_000) ? plan.tier2 + naira(5_000) : naira(15_000);

  const steps: { done: boolean; person: Person; entries: () => Entry[] }[] = [
    {
      done: done.lastNight,
      person: emeka,
      entries: () => {
        const shift = opening(emeka, before(8 * 60 + 30), [overnight], 'per_transaction');
        return [shift, sale(shift, overnight, before(7 * 60 + 50), litres(20), 'cash')];
      },
    },
    {
      done: done.first,
      person: halima,
      entries: () => {
        const shift = opening(halima, at(0.02), [main, ago], 'totals');
        const sold: [Nozzle, bigint][] = [
          [main, litres(400)],
          [ago, litres(150)],
        ];
        return [shift, closing(shift, at(0.24), sold, naira(200_000), naira(120_000), 0n)];
      },
    },
    {
      done: done.second,
      person: musa,
      entries: () => {
        const shift = opening(musa, at(0.26), [main], 'totals', 12_500n);
        const sold: [Nozzle, bigint][] = [[main, litres(500)]];
        return [shift, closing(shift, at(0.48), sold, naira(250_000), naira(90_000), -withinLimit)];
      },
    },
    {
      done: done.third,
      person: chidi,
      entries: () => {
        const shift = opening(chidi, at(0.5), [main, ago], 'totals');
        const sold: [Nozzle, bigint][] = [
          [main, litres(300)],
          [ago, litres(200)],
        ];
        return [shift, closing(shift, at(0.72), sold, naira(120_000), naira(100_000), -aboveLimit)];
      },
    },
    {
      // SHF-13, BR-SHF-09: the day's terminal, ₦12,000 below the ₦570,000 of card sales the closings recorded.
      done: done.terminal,
      person: tunde,
      entries: () => [
        {
          table: 'terminal_totals',
          at: at(0.73),
          data: {
            trading_day: day,
            label: 'POS 1',
            total_kobo: naira(570_000 - 12_000).toString(),
          },
        },
      ],
    },
    {
      done: done.now,
      person: funke,
      entries: () => {
        const shift = opening(funke, at(0.76), [main], 'per_transaction');
        return [
          shift,
          sale(shift, main, at(0.82), litres(30), 'cash'),
          sale(shift, main, at(0.9), litres(15), 'transfer'),
        ];
      },
    },
  ];
  // Every record is made before anything goes up, so a price change stops the run before it starts.
  const batches = steps
    .filter((step) => !step.done)
    .map((step) => [step.person, step.entries()] as const);
  const version = (
    JSON.parse(
      readFileSync(new URL('../../../apps/station/app.json', import.meta.url), 'utf8'),
    ) as {
      expo: { version: string };
    }
  ).expo.version;
  for (const [person, entries] of batches) await upload(apiUrl, version, person, entries);

  console.log(`Added the demo day ${day} at Sunrise Ikeja through the phone's upload path:`);
  console.log(`  ${halima.name}: closed, no difference`);
  console.log(
    `  ${musa.name}: short ₦${(withinLimit / 100n).toLocaleString('en-NG')}, for the manager; ${main.label} opened 12.5 L above its last closing`,
  );
  console.log(
    `  ${chidi.name}: short ₦${(aboveLimit / 100n).toLocaleString('en-NG')}, for the owner`,
  );
  console.log(`  ${emeka.name}: open since the trading day before`);
  console.log(`  ${funke.name}: open now`);
  console.log('  POS 1: ₦558,000 against ₦570,000 of card sales');
}

/** The free nozzles of Ikeja in pump order; a pump with a PMS and an AGO nozzle is added while too few are free. */
async function freeNozzles(tx: TenantTx, need: { pms: number; ago: boolean }): Promise<Nozzle[]> {
  for (let tries = 0; ; tries++) {
    const { rows } = await tx.execute<{
      id: string;
      label: string;
      product_id: string;
      preset: 'PMS' | 'AGO';
      meter: string;
    }>(sql`
      SELECT n.id, p.name || ' ' || n.name AS label, t.product_id, pr.preset_key AS preset,
             n.meter_reading::text AS meter
        FROM nozzles n
        JOIN pumps p ON p.id = n.pump_id
        JOIN tanks t ON t.id = n.tank_id
        JOIN products pr ON pr.id = t.product_id
       WHERE n.station_id = ${IKEJA} AND n.archived_at IS NULL AND p.archived_at IS NULL
         AND p.out_of_service_at IS NULL AND pr.preset_key IN ('PMS', 'AGO')
         AND NOT EXISTS (SELECT 1 FROM shift_nozzles s WHERE s.nozzle_id = n.id AND s.released_at IS NULL)
       ORDER BY p.name, n.name`);
    const free = rows.map((row) => ({
      id: row.id,
      label: row.label,
      productId: row.product_id,
      preset: row.preset,
      meterMl: meterReadingToMl(row.meter)!,
    }));
    if (
      free.filter((n) => n.preset === 'PMS').length >= need.pms &&
      (!need.ago || free.some((n) => n.preset === 'AGO'))
    )
      return free;
    if (tries === 2) throw new Error('Ikeja has too few free nozzles for a demo day.');
    const { rows: named } = await tx.execute<{ next: number }>(sql`
      SELECT count(*)::int + 1 AS next FROM pumps WHERE station_id = ${IKEJA}`);
    let number = named[0]!.next;
    while (
      (
        await tx.execute(
          sql`SELECT 1 FROM pumps WHERE station_id = ${IKEJA} AND name = ${`Pump ${number}`}`,
        )
      ).rows.length > 0
    )
      number++;
    const name = `Pump ${number}`;
    const [pump] = (
      await tx.execute<{ id: string }>(sql`
        INSERT INTO pumps (tenant_id, station_id, name) VALUES (${TENANT}, ${IKEJA}, ${name}) RETURNING id`)
    ).rows;
    for (const [nozzle, tank] of [
      ['A', 'Tank 1 (PMS)'],
      ['B', 'Tank 2 (AGO)'],
    ] as const) {
      await tx.execute(sql`
        INSERT INTO nozzles (tenant_id, station_id, pump_id, tank_id, name, starting_meter, meter_reading)
        SELECT ${TENANT}, ${IKEJA}, ${pump!.id}, id, ${nozzle}, 1000, 1000
          FROM tanks WHERE station_id = ${IKEJA} AND name = ${tank}`);
    }
    console.log(
      `Earlier shifts hold Ikeja's nozzles, so ${name} was added with a PMS and an AGO nozzle.`,
    );
  }
}

async function pricesOf(tx: TenantTx): Promise<Price[]> {
  const { rows } = await tx.execute<{
    product_id: string;
    station_id: string | null;
    price_kobo: string;
    effective_at: string | Date;
    ends_at: string | Date | null;
  }>(sql`
    SELECT product_id, station_id, price_kobo::text, effective_at, ends_at FROM prices
     WHERE unit_id IS NULL AND (station_id IS NULL OR station_id = ${IKEJA})`);
  return rows.map((row) => ({
    productId: row.product_id,
    stationId: row.station_id,
    priceKobo: BigInt(row.price_kobo),
    effectiveAt: new Date(row.effective_at),
    endsAt: row.ends_at === null ? null : new Date(row.ends_at),
  }));
}

/** DEV-05: a record id made as a device makes it, a UUIDv7 of when it was made. */
function recordId(at: Date): string {
  return uuidv7(at.getTime(), randomBytes(10));
}

/** PLT-05, DEV-02: the attendant signs in on the Ikeja tablet, then their records go up as the phone sends them. */
async function upload(apiUrl: string, version: string, person: Person, entries: Entry[]) {
  const headers = {
    'content-type': 'application/json',
    'x-device-credential': DEVICE_CREDENTIAL,
    [APP_VERSION_HEADER]: version,
  };
  const signIn = await fetch(new URL('/device/sign-in', apiUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify({ staffNumber: person.staffNumber, pin: person.pin }),
  }).catch(() => {
    throw new Error(
      `The API at ${apiUrl} is not running. Start it (pnpm dev or pnpm demo:start) and run this again.`,
    );
  });
  if (signIn.status !== 200)
    throw new Error(
      `${person.name} could not sign in on the Ikeja tablet: ${signIn.status} ${await signIn.text()}`,
    );
  const { token } = (await signIn.json()) as { token: string };
  const response = await fetch(new URL('/sync/upload', apiUrl), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      [APP_VERSION_HEADER]: version,
    },
    body: JSON.stringify({
      entries: entries.map((entry) => ({
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table: entry.table,
        id: entry.id ?? recordId(entry.at),
        data: entry.data,
        createdAt: entry.at.toISOString(),
        createdBy: person.id,
      })),
    }),
  });
  if (response.status !== 200)
    throw new Error(
      `The upload for ${person.name} failed: ${response.status} ${await response.text()}`,
    );
  const { results } = (await response.json()) as {
    results: { status: string; code?: string; reason?: string }[];
  };
  results.forEach((result, i) => {
    if (result.status !== 'applied')
      throw new Error(
        `${person.name}'s ${entries[i]!.table} was ${result.status}: ${result.code ?? ''} ${result.reason ?? ''}`,
      );
  });
}
