import { expect, it } from 'vitest';
import { supportAccess, type SupportGrant } from './support.js';

const now = new Date('2027-01-05T09:00:00Z');
const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
const grant = (
  access: 'read' | 'write',
  hours: number,
  endedAt: Date | null = null,
): SupportGrant => ({ access, expiresAt: at(hours), endedAt });

it('ADM-06 access lasts until its hour and not a moment longer', () => {
  expect(supportAccess([], now)).toEqual({ read: null, write: null });
  expect(supportAccess([grant('read', 4)], now)).toEqual({ read: at(4), write: null });
  expect(supportAccess([grant('read', 4)], at(4))).toEqual({ read: null, write: null });
  expect(supportAccess([grant('read', 4, now)], now).read).toBeNull();
});

it('ADM-06 changing needs its own grant, and the one to look as well', () => {
  expect(supportAccess([grant('write', 1)], now)).toEqual({ read: null, write: null });
  expect(supportAccess([grant('read', 4), grant('write', 1)], now).write).toEqual(at(1));
  expect(supportAccess([grant('read', 1), grant('write', 4)], now).write).toEqual(at(1));
  expect(supportAccess([grant('read', 1, now), grant('write', 4)], now).write).toBeNull();
});
