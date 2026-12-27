// PLT-01 cross-tenant checks for photos of records (NFR-22, SHF-01, SHF-13). routes.ts spreads them in.
import { randomUUID } from 'node:crypto';
import { withClient } from '@dip-ledger/db/testing';
import { leaks } from '../support/world.js';
import type { RouteEntry, TwoTenants } from './routes.js';

/** A terminal total of B's with a kept slip photo, straight into B's rows. */
async function photoOfB({ adminUrl, b }: TwoTenants) {
  const [totalId, documentId] = [randomUUID(), randomUUID()];
  const objectPath = `documents/terminal_summary/${totalId}/${documentId}.jpg`;
  await withClient(adminUrl, async (admin) => {
    await admin.query(
      `INSERT INTO terminal_totals (id, tenant_id, station_id, trading_day, label, total_kobo, entered_at,
         created_by)
       VALUES ($1, $2, $3, '2026-12-19', 'POS B', 100000, now(), $4)`,
      [totalId, b.tenantId, b.stationId, b.manager.userId],
    );
    await admin.query(
      `INSERT INTO documents (id, tenant_id, station_id, doc_type, entity_type, entity_id, object_path,
         content_type, size_bytes, created_by)
       VALUES ($1, $2, $3, 'terminal_summary', 'terminal_total', $4, $5, 'image/jpeg', 1000, $6)`,
      [documentId, b.tenantId, b.stationId, totalId, objectPath, b.manager.userId],
    );
  });
  return { totalId, documentId, objectPath };
}

async function documentsOfB({ adminUrl, b }: TwoTenants) {
  return withClient(adminUrl, async (admin) => {
    const { rows } = await admin.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM documents WHERE tenant_id = $1',
      [b.tenantId],
    );
    return rows[0]!.n;
  });
}

/** A's callers add a photo to B's record: refused, naming nothing of B, and B keeps no new photo. */
function refusesPhotoOfB(path: string): RouteEntry {
  const what = `POST ${path}`;
  return {
    access: 'tenant',
    crossTenant: async (env) => {
      const ids = await photoOfB(env);
      const before = await documentsOfB(env);
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA, env.deviceA]) {
        const response = await caller.post(path, {
          id: randomUUID(),
          docType: 'terminal_summary',
          entityId: ids.totalId,
          nozzleId: null,
          contentType: 'image/jpeg',
          sizeBytes: 3,
        });
        const text = await response.text();
        if (response.status !== 404 && response.status !== 403)
          failures.push(
            `${what}: expected 404 or 403, got ${response.status} ${text.slice(0, 200)}`,
          );
        failures.push(...leaks(text, env.b).map((leak) => `${what}: ${leak}`));
        if (text.includes('uploadUrl'))
          failures.push(`${what}: gave an upload link for B's record`);
      }
      const after = await documentsOfB(env);
      if (before !== after) failures.push(`${what}: B's photos changed: ${before} -> ${after}`);
      return failures;
    },
  };
}

export const DOCUMENT_ROUTES: Record<string, RouteEntry> = {
  'POST /documents/uploads': refusesPhotoOfB('/documents/uploads'),
  'POST /documents/stored': refusesPhotoOfB('/documents/stored'),
  // A asks for the photos of B's record by its id: an empty list, with no link to B's file.
  'GET /documents': {
    access: 'tenant',
    crossTenant: async (env) => {
      const ids = await photoOfB(env);
      const what = 'GET /documents';
      const failures: string[] = [];
      for (const caller of [env.ownerA, env.managerA]) {
        const response = await caller.get(
          `/documents?docType=terminal_summary&entityId=${ids.totalId}`,
        );
        const text = await response.text();
        if (response.status !== 200) failures.push(`${what}: got ${response.status}`);
        else if (JSON.parse(text).documents.length !== 0)
          failures.push(`${what}: listed B's photo`);
        failures.push(...leaks(text, env.b).map((leak) => `${what}: ${leak}`));
        if (text.includes(ids.documentId) || text.includes(ids.objectPath))
          failures.push(`${what}: names B's photo`);
      }
      return failures;
    },
  },
};
