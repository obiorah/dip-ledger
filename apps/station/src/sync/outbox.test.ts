import type { SyncUploadResponse } from '@dip-ledger/contracts';
import {
  attentionFrom,
  insertStatement,
  newMetadata,
  toUploadEntries,
  type QueuedChange,
} from './outbox';

const ATTENDANT = '0193f5d2-0000-4000-8000-000000000004';
const MANAGER = '0193f5d2-0000-4000-8000-000000000005';
const NOW = new Date('2026-12-18T10:00:00.000Z');
const RECORD = '0193f5d2-0000-7000-8000-000000000010';

const SCHEMA = { shifts: ['pump_id', 'opening_meter_milli'] } as const;

function queued(overrides: Partial<QueuedChange> = {}): QueuedChange {
  return {
    clientId: 7,
    id: 'rec-1',
    op: 'PUT',
    table: 'shifts',
    opData: { pump_id: 'p-1' },
    metadata: JSON.stringify(newMetadata(MANAGER, new Date('2026-12-18T08:15:00.000Z'), 'op-abc')),
    ...overrides,
  };
}

describe('DEV-03 saving on the device', () => {
  it('DEV-03 saves a record with who made it and when, as parameters only', () => {
    const meta = newMetadata(ATTENDANT, NOW, 'op-1');
    const { sql, params } = insertStatement(
      SCHEMA,
      'shifts',
      RECORD,
      { pump_id: 'p-1', opening_meter_milli: '1250000' },
      meta,
    );
    expect(sql).toBe(
      'INSERT INTO shifts (id, pump_id, opening_meter_milli, _metadata) VALUES (?, ?, ?, ?)',
    );
    expect(params).toEqual([RECORD, 'p-1', '1250000', JSON.stringify(meta)]);
  });

  it('DEV-03 refuses a table or column the app does not have', () => {
    const meta = newMetadata(ATTENDANT, NOW, 'op-1');
    expect(() => insertStatement(SCHEMA, 'users', RECORD, {}, meta)).toThrow('not a local table');
    expect(() =>
      insertStatement(SCHEMA, 'shifts', RECORD, { 'pump_id); DROP TABLE x;--': 1 }, meta),
    ).toThrow('has no column');
  });

  it('DEV-05 saves a record only under a UUIDv7 id made on the device', () => {
    const meta = newMetadata(ATTENDANT, NOW, 'op-1');
    for (const id of ['rec-1', '0193f5d2-0000-4000-8000-000000000010', '']) {
      expect(() => insertStatement(SCHEMA, 'shifts', id, {}, meta)).toThrow('not a UUIDv7');
    }
  });

  it('DEV-03 uploads each change as made by its creator at its device time', () => {
    const [entry] = toUploadEntries([queued()], ATTENDANT, NOW);
    expect(entry).toEqual({
      opId: 'op-abc',
      op: 'PUT',
      table: 'shifts',
      id: 'rec-1',
      data: { pump_id: 'p-1' },
      createdAt: '2026-12-18T08:15:00.000Z',
      createdBy: MANAGER,
    });
  });

  it('DEV-05 keeps a stable opId for a change without metadata, so a retry is a no-op', () => {
    const change = queued({ metadata: undefined });
    const first = toUploadEntries([change], ATTENDANT, NOW);
    const retry = toUploadEntries([change], ATTENDANT, new Date('2026-12-18T11:00:00.000Z'));
    expect(first[0]?.opId).toBe('queue-shifts-rec-1-7');
    expect(retry[0]?.opId).toBe(first[0]?.opId);
    expect(first[0]?.createdBy).toBe(ATTENDANT);
  });
});

describe('DEV-09 refused changes are kept', () => {
  it('DEV-09 keeps every rejected or held change with the reason, and nothing applied', () => {
    const sent = toUploadEntries(
      [
        queued({ id: 'a', metadata: JSON.stringify(newMetadata(ATTENDANT, NOW, 'op-a')) }),
        queued({ id: 'b', metadata: JSON.stringify(newMetadata(ATTENDANT, NOW, 'op-b')) }),
        queued({ id: 'c', metadata: JSON.stringify(newMetadata(ATTENDANT, NOW, 'op-c')) }),
      ],
      ATTENDANT,
      NOW,
    );
    const response: SyncUploadResponse = {
      deviceRevoked: false,
      results: [
        { opId: 'op-a', status: 'applied' },
        {
          opId: 'op-b',
          status: 'rejected',
          code: 'PERMISSION_DENIED',
          reason: 'Not allowed',
        },
        { opId: 'op-c', status: 'held', code: 'DEVICE_REVOKED' },
      ],
    } as SyncUploadResponse;

    const items = attentionFrom(sent, response);
    expect(items.map((item) => [item.recordId, item.code, item.reason])).toEqual([
      ['b', 'PERMISSION_DENIED', 'Not allowed'],
      ['c', 'DEVICE_REVOKED', 'Kept for a manager to review'],
    ]);
    expect(items[0]?.data).toBe(JSON.stringify({ pump_id: 'p-1' }));
    expect(items[0]?.createdBy).toBe(ATTENDANT);
  });
});
