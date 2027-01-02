import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PinReset } from '../components/pin-reset';
import type { StaffMember } from '../lib/api';

const person = (role: StaffMember['roles'][number]['role']): StaffMember => ({
  membershipId: 'm1',
  userId: 'u1',
  name: 'Tunde Bakare',
  email: null,
  staffNumber: '0002',
  deactivatedAt: null,
  roles: [{ id: 'r1', role, stationId: 's1' }],
});
const html = (role: Parameters<typeof person>[0], byOwner: boolean) =>
  renderToStaticMarkup(
    <PinReset person={person(role)} byOwner={byOwner} act={() => Promise.resolve(true)} />,
  );

it("PLT-06 only an owner is offered to reset a manager's PIN", () => {
  expect(html('station_manager', false)).toContain('Only an owner can reset the PIN of a manager.');
  expect(html('station_manager', false)).not.toContain('<form');
  expect(html('station_manager', true)).toContain('Temporary PIN');
  expect(html('pump_attendant', false)).toContain('Temporary PIN');
});
