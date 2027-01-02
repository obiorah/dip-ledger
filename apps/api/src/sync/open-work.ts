import { sql, type TenantTx } from '@dip-ledger/db';
import type { SyncUploadEntry } from '@dip-ledger/contracts';

// BIL-08, ROLE-05 (CTO, 2 Jan 2027): a shift or till that is open can always be finished, also after the plan lost the
// feature or the person lost the right, and the device knows it.

// TODO(PRD-GAP): ROLE-05, BIL-08: what may still be recorded? Meanwhile: without the right only its closing, which a
// manager looks at; without the feature all of its records, flagged.

/** What ends a shift or till, or is needed to end it. Nothing that sells more. */
const FINISHING: readonly string[] = [
  'shift_price_readings',
  'shift_closings',
  'shift_declarations',
  'terminal_totals',
  'till_closings',
];

/** The records that start a shift or till; they finish nothing. */
const STARTING: readonly string[] = ['shifts', 'till_sessions'];

const uuid = (value: unknown) => (typeof value === 'string' && value ? value : null);

export interface OpenWork {
  /** By the device that opened it. */
  openedAt: Date;
  /** Whose shift or till it is. */
  ownerId: string;
  /** Whether this record ends it, rather than adds to it. */
  finishes: boolean;
}

/** The shift or shop till that a record belongs to; null for one of neither, and for one that starts it. */
export async function openWorkOf(tx: TenantTx, entry: SyncUploadEntry): Promise<OpenWork | null> {
  if (STARTING.includes(entry.table)) return null;
  const data = entry.data as Record<string, unknown>;
  const shiftId = uuid(data.shift_id);
  const tillId = uuid(data.till_session_id);
  const saleId = entry.table === 'fuel_sale_voids' ? uuid(data.sale_id) : null;
  const declarationId = entry.table === 'shift_decisions' ? uuid(data.declaration_id) : null;
  const shift = sql`SELECT s.opened_at, s.attendant_id AS owner_id FROM shifts s`;
  const query = saleId
    ? sql`${shift} JOIN fuel_sales f ON f.shift_id = s.id WHERE f.id = ${saleId}`
    : declarationId
      ? sql`${shift} JOIN shift_declarations d ON d.shift_id = s.id WHERE d.id = ${declarationId}`
      : shiftId
        ? sql`${shift} WHERE s.id = ${shiftId}`
        : tillId
          ? sql`SELECT opened_at, cashier_id AS owner_id FROM till_sessions WHERE id = ${tillId}`
          : null;
  if (!query) return null;
  const { rows } = await tx.execute<{ opened_at: string | Date; owner_id: string }>(query);
  const [row] = rows;
  return row
    ? {
        openedAt: new Date(row.opened_at),
        ownerId: row.owner_id,
        finishes: FINISHING.includes(entry.table),
      }
    : null;
}
