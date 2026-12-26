// pnpm db:seed --walk: what the station redesign's final walk needs beyond a demo day (pnpm db:seed --today) at
// Sunrise Ikeja. Like --today it runs on its own, only against a local database and a local API, and adds its
// records the way the phone does: each person signs in on the Ikeja tablet and uploads through POST /sync/upload.
//
//   Ngozi Eze      a closed shift on most trading days since the demo people joined (1 Dec), for reports a
//                  month back, with some days left empty; and today a shift over by ₦3,000, for the manager
//   Kemi Bello     open now, one nozzle, 600 sales (README section 8: a shift with 600 sales)
//   Adaeze Nwosu   the owner gets the staff PIN 1010, so the walk can sign in on the phone as the owner
//
// Running it again adds nothing that is already there, and it never changes or removes a record.
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { priceInForce, tradingDayBounds, tradingDayOf } from '@dip-ledger/domain';
import { requireEnv } from '../src/env.js';
import { hashPin } from '../src/secrets.js';
import type { TenantDatabase } from '../src/tenant.js';
import type { Business, Person } from './seed-demo.js';
import { DEMO_SINCE, seedPerson } from './seed-people.js';
import {
  freeNozzles,
  local,
  meterText,
  pricesOf,
  recordId,
  upload,
  type Entry,
  type Nozzle,
} from './seed-today.js';

const id = (n: number) => `5eed0000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const TENANT = id(100);
const IKEJA = id(101);
const OWNER = id(1);
const OWNER_PIN = '1010';
const MINUTE = 60_000;
const SALES = 600;
/** The contract takes 500 entries a request, but the API body limit is smaller. */
const BATCH = 100;

const attendant = (n: number, name: string, pin: string): Person => ({
  id: id(n),
  name,
  email: null,
  staffNumber: n.toString().padStart(4, '0'),
  pin,
  roles: [{ role: 'pump_attendant', station: 'ikeja' }],
  since: DEMO_SINCE,
});
const ngozi = attendant(15, 'Ngozi Eze', '5555');
const kemi = attendant(16, 'Kemi Bello', '6666');
const sunrise: Pick<Business, 'id' | 'stations' | 'people'> = {
  id: TENANT,
  stations: { ikeja: IKEJA },
  people: [],
};

const litres = (n: number) => BigInt(n) * 1000n;
const naira = (n: number) => BigInt(n) * 100n;
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export async function seedWalk(db: TenantDatabase): Promise<void> {
  const apiUrl = requireEnv('API_URL');
  local(requireEnv('DATABASE_URL'), 'DATABASE_URL');
  local(apiUrl, 'API_URL');
  const now = new Date();

  const plan = await db.withTenant({ tenantId: TENANT, userId: null }, async (tx) => {
    const [tenant] = (
      await tx.execute<{ start: string }>(sql`
        SELECT trading_day_start::text AS start FROM tenants WHERE id = ${TENANT}`)
    ).rows;
    if (!tenant) throw new Error('Sunrise Fuels is not seeded. Run pnpm db:seed first.');
    for (const person of [ngozi, kemi]) await seedPerson(tx, sunrise, person, '');
    await tx.execute(sql`
      INSERT INTO staff_pins (tenant_id, membership_id, pin_hash)
      SELECT ${TENANT}, id, ${await hashPin(OWNER_PIN)} FROM memberships
       WHERE tenant_id = ${TENANT} AND user_id = ${OWNER}
      ON CONFLICT (membership_id) DO NOTHING`);
    const days = async (person: Person) =>
      new Set(
        (
          await tx.execute<{ day: string }>(sql`
            SELECT DISTINCT trading_day::text AS day FROM shifts
             WHERE station_id = ${IKEJA} AND attendant_id = ${person.id}`)
        ).rows.map((row) => row.day),
      );
    return {
      start: tenant.start,
      today: tradingDayOf(now, tenant.start),
      ngozi: await days(ngozi),
      kemi: await days(kemi),
      nozzles: await freeNozzles(tx, { pms: 2, ago: false }),
      prices: await pricesOf(tx),
    };
  });

  const { start, today, nozzles, prices } = plan;
  const [first, second] = nozzles.filter((nozzle) => nozzle.preset === 'PMS');
  if (!first || !second) throw new Error('Ikeja has too few free PMS nozzles for the walk.');
  const meters = new Map(nozzles.map((nozzle) => [nozzle.id, nozzle.meterMl]));
  const priceOf = (nozzle: Nozzle, at: Date) => {
    const price = priceInForce(prices, nozzle.productId, IKEJA, at);
    if (!price) throw new Error(`${nozzle.label} has no price at ${at.toISOString()}.`);
    return price.priceKobo;
  };
  const opening = (person: Person, at: Date, nozzle: Nozzle, mode: string): Entry => ({
    table: 'shifts',
    at,
    id: recordId(at),
    data: {
      attendant_id: person.id,
      mode,
      nozzles: JSON.stringify([
        {
          nozzle_id: nozzle.id,
          previous_meter: meterText(meters.get(nozzle.id)!),
          opening_meter: meterText(meters.get(nozzle.id)!),
        },
      ]),
    },
  });
  const closing = (
    shift: Entry,
    at: Date,
    nozzle: Nozzle,
    ml: bigint,
    differenceKobo: bigint,
  ): Entry => {
    if (priceOf(nozzle, shift.at) !== priceOf(nozzle, at))
      throw new Error(`The price of ${nozzle.label} changes during ${shift.at.toISOString()}.`);
    const sales = (ml * priceOf(nozzle, at)) / 1000n;
    const card = sales / 4n;
    const transfer = sales / 5n;
    const expectedCash = sales - card - transfer;
    meters.set(nozzle.id, meters.get(nozzle.id)! + ml);
    return {
      table: 'shift_closings',
      at,
      data: {
        shift_id: shift.id!,
        nozzles: JSON.stringify([
          { nozzle_id: nozzle.id, closing_meter: meterText(meters.get(nozzle.id)!) },
        ]),
        card_kobo: card.toString(),
        transfer_kobo: transfer.toString(),
        declared_cash_kobo: (expectedCash + differenceKobo).toString(),
        expected_cash_kobo: expectedCash.toString(),
      },
    };
  };

  const batches: [Person, Entry[]][] = [];
  // Reports a month back: one closed shift a day from the first trading day the demo people held roles, up to the
  // first day that already has shifts. Every sixth day stays empty, for "a day without shifts".
  const joined = new Date(DEMO_SINCE);
  let day = tradingDayOf(joined, start);
  if (tradingDayBounds(day, start).from < joined) day = addDays(day, 1);
  for (let n = 0; day < addDays(today, -7); day = addDays(day, 1), n++) {
    if (n % 6 === 5 || plan.ngozi.has(day)) continue;
    const { from } = tradingDayBounds(day, start);
    const shift = opening(ngozi, new Date(from.getTime() + 60 * MINUTE), first, 'totals');
    const close = new Date(from.getTime() + 9 * 60 * MINUTE);
    batches.push([ngozi, [shift, closing(shift, close, first, litres(300 + (n % 5) * 40), 0n)]]);
  }

  const { from: todayFrom } = tradingDayBounds(today, start);
  const span = now.getTime() - 10 * MINUTE - todayFrom.getTime();
  if (span < 60 * MINUTE)
    throw new Error(`The trading day ${today} began less than 70 minutes ago. Run it again later.`);
  const at = (fraction: number) => new Date(todayFrom.getTime() + Math.round(span * fraction));
  if (!plan.ngozi.has(today)) {
    // BR-SHF-08: over by ₦3,000, above the tenant's first limit, so the station manager decides it.
    const shift = opening(ngozi, at(0.05), first, 'totals');
    batches.push([ngozi, [shift, closing(shift, at(0.2), first, litres(250), naira(3_000))]]);
  }
  if (!plan.kemi.has(today)) {
    const shift = opening(kemi, at(0.25), second, 'per_transaction');
    const sales: Entry[] = [];
    for (let i = 0; i < SALES; i++) {
      const time = at(0.25 + (0.74 * (i + 1)) / (SALES + 1));
      const ml = litres(5 + (i % 8) * 5) + BigInt((i * 137) % 1000);
      const price = priceOf(second, time);
      sales.push({
        table: 'fuel_sales',
        at: time,
        data: {
          shift_id: shift.id!,
          nozzle_id: second.id,
          entered_as: 'litres',
          quantity_milli: ml.toString(),
          unit_price_kobo: price.toString(),
          amount_kobo: ((ml * price) / 1000n).toString(),
          method: ['cash', 'cash', 'transfer', 'card'][i % 4]!,
        },
      });
    }
    batches.push([kemi, [shift, ...sales.slice(0, BATCH - 1)]]);
    for (let i = BATCH - 1; i < SALES; i += BATCH) batches.push([kemi, sales.slice(i, i + BATCH)]);
  }

  const version = (
    JSON.parse(
      readFileSync(new URL('../../../apps/station/app.json', import.meta.url), 'utf8'),
    ) as { expo: { version: string } }
  ).expo.version;
  for (const [person, entries] of batches) await upload(apiUrl, version, person, entries);

  const history = batches.filter(
    ([person, entries]) => person === ngozi && entries[0]!.at < todayFrom,
  ).length;
  const added = (person: Person) => batches.some(([who]) => who === person);
  console.log(`Walk data at Sunrise Ikeja, added through the phone's upload path where missing:`);
  console.log(
    `  ${ngozi.name} (0015, PIN 5555): ${history} closed shifts added before ${addDays(today, -7)}`,
  );
  console.log(
    `  ${ngozi.name}: today over by ₦3,000, for the manager${added(ngozi) && !plan.ngozi.has(today) ? '' : ' (already there)'}`,
  );
  console.log(
    `  ${kemi.name} (0016, PIN 6666): open now with ${SALES} sales${added(kemi) ? '' : ' (already there)'}`,
  );
  console.log(`  Adaeze Nwosu (0001): staff PIN ${OWNER_PIN} for the phone`);
}
