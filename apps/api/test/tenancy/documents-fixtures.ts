// PLT-01 cross-tenant suite for photos of records (NFR-22, SHF-01, SHF-13). A kept photo is append-only.
import { randomUUID } from 'node:crypto';
import type { TableFixture, TenantRefs } from './fixtures.js';

function need(refs: TenantRefs | undefined): TenantRefs {
  if (!refs) throw new Error('This fixture needs the tenant refs from createRefs');
  return refs;
}

export const DOCUMENT_FIXTURES: Record<string, TableFixture> = {
  documents: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => {
      const id = randomUUID();
      return {
        id,
        tenant_id: tenantId,
        station_id: need(refs).stationId,
        doc_type: 'meter_photo',
        entity_type: 'shift',
        entity_id: need(refs).shiftId,
        nozzle_id: need(refs).nozzleId,
        object_path: `documents/meter_photo/${need(refs).shiftId}/${id}.jpg`,
        content_type: 'image/jpeg',
        size_bytes: '1000',
        created_by: need(refs).userId,
      };
    },
  },
};
