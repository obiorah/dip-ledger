// A person of a demo business: their login, membership, roles and staff PIN. Idempotent like seed.ts: a row
// that exists is left alone.
import { sql } from 'drizzle-orm';
import { hashPin } from '../src/secrets.js';
import type { TenantTx } from '../src/tenant.js';
import type { Business, Person } from './seed-demo.js';

const NO_EMAIL = 'no-email.dipledger.invalid';

/**
 * When Sunrise's and Harbour's demo people joined, and when their roles began: their prices are effective from
 * then too (seed-setup.ts). DEV-03: the API checks the roles held when each record was made, and a demo day's
 * records (seed-today.ts) are dated before it runs, so they must not join at the moment of seeding.
 */
export const DEMO_SINCE = '2026-12-01T05:00:00Z';

export async function seedPerson(
  tx: TenantTx,
  business: Pick<Business, 'id' | 'stations' | 'people'>,
  person: Person,
  passwordHash: string,
) {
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
    INSERT INTO memberships (tenant_id, user_id, staff_number, created_at, deactivated_at, deactivated_by)
    VALUES (${business.id}, ${person.id}, ${person.staffNumber},
            coalesce(${person.since ?? null}::timestamptz, now()),
            ${person.deactivated ? sql`now()` : null}, ${person.deactivated ? business.people[0]!.id : null})
    ON CONFLICT (tenant_id, user_id) DO UPDATE SET staff_number = memberships.staff_number
    RETURNING id`);
  const membershipId = membership.rows[0]!.id;
  for (const role of person.roles) {
    const stationId = role.station ? business.stations[role.station]! : null;
    await tx.execute(sql`
      INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
      SELECT ${business.id}, ${membershipId}, ${role.role}, ${stationId},
             coalesce(${person.since ?? null}::timestamptz, now())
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
