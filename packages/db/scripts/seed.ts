// pnpm db:seed: two demo businesses for local development (P1.1). pnpm db:seed --demo "<name>": one
// clean business for a rehearsal or a demo, with no shifts (see seed-demo.ts).
// Idempotent: fixed ids, and rows that exist are left alone. Runs as app_user through withTenant,
// so the seed obeys row-level security like the API does. Local only: never run it against staging
// or production. All names are made up; addresses use example.com.
import { hashPassword } from 'better-auth/crypto';
import { sql } from 'drizzle-orm';
import { loadRootEnv, requireEnv } from '../src/env.js';
import { hashPin, sha256 } from '../src/secrets.js';
import { createTenantDatabase, type TenantTx } from '../src/tenant.js';
import { demoBusiness, type Business, type Person } from './seed-demo.js';
import { seedMart, seedStationSetup } from './seed-setup.js';

loadRootEnv();
const db = createTenantDatabase(requireEnv('DATABASE_URL'), { max: 2 });

const PASSWORD = 'dipledger-demo';
const GROWTH_V1 = '00000000-0000-4000-8000-000000000102';
const NO_EMAIL = 'no-email.dipledger.invalid';

const id = (n: number) => `5eed0000-0000-4000-8000-${n.toString().padStart(12, '0')}`;

// Someone in both businesses, to show the tenant switcher (PLT-08, ROLE-06).
const shared: Person = {
  id: id(9),
  name: 'Ngozi Okafor',
  email: 'accountant@example.com',
  staffNumber: '0009',
  roles: [{ role: 'accountant', station: null }],
};

const standard: Business[] = [
  {
    id: id(100),
    name: 'Sunrise Fuels Ltd (demo)',
    slug: 'sunrise-fuels-demo',
    stations: { ikeja: id(101), lekki: id(102) },
    setup: [
      { id: id(101), code: 'IKJ', address: '1 Demo Avenue', state: 'Lagos', lga: 'Ikeja' },
      { id: id(102), code: 'LEK', address: '2 Demo Road', state: 'Lagos', lga: 'Eti-Osa' },
    ],
    device: { id: id(110), station: 'ikeja', secret: 'demo-device-secret-sunrise' },
    people: [
      {
        id: id(1),
        name: 'Adaeze Nwosu',
        email: 'owner.sunrise@example.com',
        staffNumber: '0001',
        roles: [{ role: 'owner', station: null }],
      },
      {
        id: id(2),
        name: 'Tunde Bakare',
        email: 'manager.sunrise@example.com',
        staffNumber: '0002',
        pin: '2468',
        roles: [{ role: 'station_manager', station: 'ikeja' }],
      },
      {
        id: id(3),
        name: 'Musa Ibrahim',
        email: null,
        staffNumber: '0003',
        pin: '1234',
        roles: [{ role: 'pump_attendant', station: 'ikeja' }],
      },
      // Stock reports only, no shift reports (README of the web redesign, W043 and the final walk).
      {
        id: id(6),
        name: 'Bola Adeyemi',
        email: 'store.sunrise@example.com',
        staffNumber: '0006',
        pin: '1357',
        roles: [{ role: 'storekeeper', station: 'ikeja' }],
      },
      {
        id: id(5),
        name: 'Grace Effiong',
        email: null,
        staffNumber: '0008',
        deactivated: true,
        roles: [{ role: 'pump_attendant', station: 'ikeja' }],
      },
      shared,
    ],
  },
  {
    id: id(200),
    name: 'Harbour Petroleum (demo)',
    slug: 'harbour-petroleum-demo',
    stations: { apapa: id(201) },
    setup: [{ id: id(201), code: 'APP', address: '3 Demo Street', state: 'Lagos', lga: 'Apapa' }],
    people: [
      {
        id: id(4),
        name: 'Chinedu Eze',
        email: 'owner.harbour@example.com',
        staffNumber: '0001',
        roles: [{ role: 'owner', station: null }],
      },
      shared,
    ],
  },
];

async function seedBusiness(tx: TenantTx, business: Business, passwordHash: string) {
  await tx.execute(sql`
    INSERT INTO tenants (id, name, slug) VALUES (${business.id}, ${business.name}, ${business.slug})
    ON CONFLICT (id) DO NOTHING`);
  // BR-SUB-01: a 30-day trial with Growth features.
  await tx.execute(sql`
    INSERT INTO subscriptions (tenant_id, plan_version_id, status, trial_ends_at)
    VALUES (${business.id}, ${GROWTH_V1}, 'trialing', now() + interval '30 days')
    ON CONFLICT (tenant_id) DO NOTHING`);
  for (const [name, stationId] of Object.entries(business.stations)) {
    await tx.execute(sql`
      INSERT INTO stations (id, tenant_id, name) VALUES (${stationId}, ${business.id}, ${titleCase(name)})
      ON CONFLICT (id) DO NOTHING`);
  }
  if (business.device) {
    const { id: deviceId, station, secret } = business.device;
    await tx.execute(sql`
      INSERT INTO devices (id, tenant_id, station_id, name, secret_hash)
      VALUES (${deviceId}, ${business.id}, ${business.stations[station]}, 'Forecourt tablet', ${sha256(secret)})
      ON CONFLICT (id) DO NOTHING`);
  }
  for (const person of business.people) {
    const email = person.email ?? `${person.id}@${NO_EMAIL}`;
    await tx.execute(sql`
      INSERT INTO users (id, name, email, email_verified) VALUES (${person.id}, ${person.name}, ${email}, true)
      ON CONFLICT (id) DO NOTHING`);
    if (person.email) {
      await tx.execute(sql`
        INSERT INTO accounts (account_id, provider_id, user_id, password)
        SELECT ${person.id}, 'credential', ${person.id}, ${passwordHash}
        WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE user_id = ${person.id} AND provider_id = 'credential')`);
    }
    const membership = await tx.execute<{ id: string }>(sql`
      INSERT INTO memberships (tenant_id, user_id, staff_number, deactivated_at, deactivated_by)
      VALUES (${business.id}, ${person.id}, ${person.staffNumber},
              ${person.deactivated ? sql`now()` : null}, ${person.deactivated ? business.people[0]!.id : null})
      ON CONFLICT (tenant_id, user_id) DO UPDATE SET staff_number = memberships.staff_number
      RETURNING id`);
    const membershipId = membership.rows[0]!.id;
    for (const role of person.roles) {
      const stationId = role.station ? business.stations[role.station]! : null;
      await tx.execute(sql`
        INSERT INTO role_assignments (tenant_id, membership_id, role, station_id)
        SELECT ${business.id}, ${membershipId}, ${role.role}, ${stationId}
        WHERE NOT EXISTS (
          SELECT 1 FROM role_assignments WHERE membership_id = ${membershipId} AND role = ${role.role}
             AND station_id IS NOT DISTINCT FROM ${stationId}::uuid AND revoked_at IS NULL)`);
    }
    if (person.pin) {
      await tx.execute(sql`
        INSERT INTO staff_pins (tenant_id, membership_id, pin_hash)
        VALUES (${business.id}, ${membershipId}, ${await hashPin(person.pin)})
        ON CONFLICT (membership_id) DO NOTHING`);
    }
  }
  const owner = business.people[0]!.id;
  await seedStationSetup(tx, business.id, owner, business.setup);
  // A pilot-sized catalogue (SET-08), so the first-sync test measures a real load (DEV-08).
  if (business.device) await seedMart(tx, business.id, owner);
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** `--demo "<name>"` seeds only that one clean business; without it, the two standard ones. */
function chosenBusinesses(args: string[]): Business[] {
  const at = args.indexOf('--demo');
  if (at === -1) return standard;
  const name = args[at + 1];
  if (!name || name.startsWith('--'))
    throw new Error('Usage: pnpm db:seed --demo "<business name>"');
  return [demoBusiness(name)];
}

const businesses = chosenBusinesses(process.argv.slice(2));

try {
  const passwordHash = await hashPassword(PASSWORD);
  for (const business of businesses) {
    await db.withTenant({ tenantId: business.id, userId: null }, (tx) =>
      seedBusiness(tx, business, passwordHash),
    );
  }
  console.log(
    `Seeded ${businesses.length === 1 ? 'one demo business' : 'two demo businesses'}. Every email login uses the password "${PASSWORD}".`,
  );
  for (const business of businesses) {
    console.log(`\n${business.name} (${business.id})`);
    for (const person of business.people) {
      const login = person.deactivated
        ? 'deactivated'
        : (person.email ?? `staff number ${person.staffNumber}, PIN ${person.pin}`);
      const roles = person.roles.map((r) => (r.station ? `${r.role}@${r.station}` : r.role));
      console.log(`  ${person.name.padEnd(16)} ${roles.join(', ').padEnd(26)} ${login}`);
    }
    if (business.device) {
      const { id: deviceId, secret } = business.device;
      console.log(`  Device header  x-device-credential: ${business.id}.${deviceId}.${secret}`);
    }
  }
} finally {
  await db.close();
}
