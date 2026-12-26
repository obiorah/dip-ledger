import { describe, expect, it } from 'vitest';
import { demoBusiness, demoSlug } from '../scripts/seed-demo.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('seed --demo: a clean, named demo business', () => {
  it('the same name gives the same ids, so seeding it again changes nothing', () => {
    expect(demoBusiness('Rehearsal Fuels')).toEqual(demoBusiness('Rehearsal Fuels'));
  });

  it('a new name gives a new business, with its own ids and logins', () => {
    const a = demoBusiness('Rehearsal Fuels');
    const b = demoBusiness('Demo Fuels');
    const ids = (x: typeof a) => [x.id, ...Object.values(x.stations), ...x.people.map((p) => p.id)];
    expect(ids(a).filter((one) => ids(b).includes(one))).toEqual([]);
    expect(a.people.map((p) => p.email)).not.toEqual(b.people.map((p) => p.email));
  });

  it('has an owner, a manager, an attendant and a cashier with PINs, and one station', () => {
    const business = demoBusiness('Rehearsal Fuels');
    expect(business).toMatchObject({ name: 'Rehearsal Fuels', slug: 'rehearsal-fuels' });
    expect(business.people.map((p) => [p.roles[0]!.role, p.email, p.staffNumber, p.pin])).toEqual([
      ['owner', 'owner.rehearsal-fuels@example.com', '0001', undefined],
      ['station_manager', 'manager.rehearsal-fuels@example.com', '0002', '2468'],
      ['pump_attendant', null, '0003', '1234'],
      ['mart_cashier', null, '0007', '8642'],
    ]);
    expect(Object.keys(business.stations)).toEqual(['ikeja']);
    expect(business.setup.map((s) => s.id)).toEqual([business.stations.ikeja]);
    expect(business.device).toBeUndefined();
    for (const one of [business.id, business.stations.ikeja!, ...business.people.map((p) => p.id)])
      expect(one).toMatch(UUID);
  });

  it('a name needs a letter or a digit', () => {
    expect(demoSlug('  Demo 31 Dec!  ')).toBe('demo-31-dec');
    expect(() => demoSlug(' -- ')).toThrow(/letter or a digit/);
  });
});
