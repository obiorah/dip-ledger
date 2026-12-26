// pnpm db:seed --demo "<name>": one more demo business, clean for a rehearsal or a demo. It has an owner,
// a manager and an attendant, one station with tanks, pumps, nozzles and prices, and no shifts. Its ids
// come from the name, so running it again with the same name changes nothing, and a new name gives a new,
// empty business. The phone joins it with a device code from the web Devices screen.
import { createHash } from 'node:crypto';
import type { StationSetup } from './seed-setup.js';

export interface Person {
  id: string;
  name: string;
  /** null: staff without email, who use the shared device only. */
  email: string | null;
  staffNumber: string;
  pin?: string;
  /** PLT-10: has left, so devices must refuse their offline sign-in. */
  deactivated?: boolean;
  roles: { role: string; station: string | null }[];
  /** When their roles began, when not at seeding: a demo day's records are dated before it ran. */
  since?: string;
}

export interface Business {
  id: string;
  name: string;
  slug: string;
  stations: Record<string, string>;
  setup: StationSetup[];
  device?: { id: string; station: string; secret: string };
  people: Person[];
}

/** Lower case, words joined by hyphens: "Rehearsal 2 Fuels" gives "rehearsal-2-fuels". */
export function demoSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) throw new Error('A demo business needs a name with a letter or a digit in it.');
  return slug;
}

/** A fixed id for one part of a named demo business, in UUID form. */
function demoId(slug: string, part: string): string {
  const hex = createHash('sha256').update(`dip-ledger-demo:${slug}:${part}`).digest('hex');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function demoBusiness(name: string): Business {
  const slug = demoSlug(name);
  const ikeja = demoId(slug, 'station:ikeja');
  return {
    id: demoId(slug, 'tenant'),
    name: name.trim(),
    slug,
    stations: { ikeja },
    setup: [{ id: ikeja, code: 'IKJ', address: '1 Demo Avenue', state: 'Lagos', lga: 'Ikeja' }],
    people: [
      {
        id: demoId(slug, 'owner'),
        name: 'Adaeze Nwosu',
        email: `owner.${slug}@example.com`,
        staffNumber: '0001',
        roles: [{ role: 'owner', station: null }],
      },
      {
        id: demoId(slug, 'manager'),
        name: 'Tunde Bakare',
        email: `manager.${slug}@example.com`,
        staffNumber: '0002',
        pin: '2468',
        roles: [{ role: 'station_manager', station: 'ikeja' }],
      },
      {
        id: demoId(slug, 'attendant'),
        name: 'Musa Ibrahim',
        email: null,
        staffNumber: '0003',
        pin: '1234',
        roles: [{ role: 'pump_attendant', station: 'ikeja' }],
      },
      // P1.5: the mart till (POS-01 to POS-14).
      {
        id: demoId(slug, 'cashier'),
        name: 'Kemi Adebayo',
        email: null,
        staffNumber: '0007',
        pin: '8642',
        roles: [{ role: 'mart_cashier', station: 'ikeja' }],
      },
    ],
  };
}
