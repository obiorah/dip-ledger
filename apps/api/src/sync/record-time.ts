import { and, devices, eq, sql, syncUploads, type TenantTx } from '@dip-ledger/db';
import { CLOCK_WARNING_MS } from '@dip-ledger/domain';
import { RECORD_TIME, type SyncUploadEntry } from '@dip-ledger/contracts';
import type { SyncContext, SyncFlag } from './sync-handlers.js';

// DEV-04, DEV-09 (CTO, 2 Jan 2027): the time of a record is checked against the server's, and against when its shift
// or till opened. The record counts either way, with the phone's time on it and the time it arrived in the journal:
// a phone with a wrong clock is no reason to leave a sale out of a shift.

/** What holds a record: the shift, or the shop till, that its line in "Needs attention" is about. */
type Holder = 'shift' | 'till' | 'fuel_void' | 'shift_decision' | 'pump_test' | 'none';
const HOLDERS: Record<string, Holder> = {
  shifts: 'shift',
  fuel_sales: 'shift',
  shift_price_readings: 'shift',
  shift_closings: 'shift',
  shift_declarations: 'shift',
  terminal_totals: 'shift',
  pump_tests: 'pump_test',
  fuel_sale_voids: 'fuel_void',
  shift_decisions: 'shift_decision',
  till_sessions: 'till',
  mart_sales: 'till',
  mart_sale_voids: 'till',
  mart_returns: 'till',
  till_closings: 'till',
  till_decisions: 'till',
  expenses: 'till',
  // Nothing counts from when these were made.
  notification_reads: 'none',
  receipt_emails: 'none',
  barcode_links: 'none',
};

const uuid = (value: unknown) => (typeof value === 'string' && value ? value : null);

/** The shift or till of a record that was just written, and the moment it cannot be before. */
async function holderOf(
  tx: TenantTx,
  entry: SyncUploadEntry,
): Promise<{ id: string; since: Date | null } | null> {
  const data = entry.data as Record<string, unknown>;
  const kind = HOLDERS[entry.table];
  const shift = (id: string | null) => sql`
    SELECT id, opened_at AS since FROM shifts WHERE id = ${id}`;
  const query =
    kind === 'shift'
      ? shift(entry.table === 'shifts' ? entry.id : uuid(data.shift_id))
      : kind === 'till'
        ? // A forecourt till counts with its shift (POS-12).
          uuid(data.shift_id)
          ? shift(uuid(data.shift_id))
          : sql`
            SELECT coalesce(shift_id, id) AS id, opened_at AS since FROM till_sessions
             WHERE id = ${entry.table === 'till_sessions' ? entry.id : uuid(data.till_session_id)}`
        : kind === 'pump_test'
          ? sql`
            SELECT s.id, s.opened_at AS since FROM pump_tests t JOIN shifts s ON s.id = t.shift_id
             WHERE t.id = ${entry.id}`
          : kind === 'fuel_void'
            ? sql`
              SELECT shift_id AS id, sold_at AS since FROM fuel_sales WHERE id = ${uuid(data.sale_id)}`
            : kind === 'shift_decision'
              ? sql`
                SELECT s.id, s.opened_at AS since FROM shift_declarations d JOIN shifts s ON s.id = d.shift_id
                 WHERE d.id = ${uuid(data.declaration_id)}`
              : null;
  if (!query) return null;
  const { rows } = await tx.execute<{ id: string; since: string | Date | null }>(query);
  const [row] = rows;
  return row ? { id: row.id, since: row.since ? new Date(row.since) : null } : null;
}

/** "3 hours 5 minutes", for a manager who compares it with a clock on the wall. */
function lengthText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const part = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');
  return (
    [part(hours, 'hour'), part(minutes % 60, 'minute')].filter(Boolean).join(' ') || '0 minutes'
  );
}

/**
 * The flag of a record that was just applied, when its time is more than five minutes after the server's or before
 * its shift, its till or the sale it voids. One open line for each shift (or shop till) and phone, so the others of
 * the same shift are applied with the flag they had, if any.
 */
export async function recordTimeFlag(
  tx: TenantTx,
  entry: SyncUploadEntry,
  context: SyncContext,
  receivedAt: Date,
  other: SyncFlag | undefined,
): Promise<SyncFlag | undefined> {
  if (HOLDERS[entry.table] === 'none') return other;
  const ahead = context.deviceAt.getTime() - receivedAt.getTime();
  const holder = await holderOf(tx, entry);
  const tooEarly = holder?.since ? holder.since.getTime() - context.deviceAt.getTime() : 0;
  if (ahead <= CLOCK_WARNING_MS && tooEarly <= 0) return other;

  // Records of no shift and no till share one line for the phone.
  const aboutId = holder?.id ?? context.deviceId;
  // The device's row makes two uploads of one phone wait for each other here.
  await tx
    .select({ id: devices.id })
    .from(devices)
    .where(eq(devices.id, context.deviceId))
    .for('update');
  const { rows: open } = await tx.execute(sql`
    SELECT 1 FROM sync_uploads u
     WHERE u.device_id = ${context.deviceId} AND u.about_id = ${aboutId} AND u.status = 'applied'
       AND NOT EXISTS (SELECT 1 FROM sync_attention_dealt d WHERE d.upload_id = u.id)
     LIMIT 1`);
  if (open.length > 0) return other;
  await tx
    .update(syncUploads)
    .set({ aboutId })
    .where(and(eq(syncUploads.deviceId, context.deviceId), eq(syncUploads.opId, entry.opId)));
  const what = holder ? 'this shift or till' : 'this phone';
  const why =
    ahead > CLOCK_WARNING_MS
      ? `The phone's clock was ${lengthText(ahead)} or more ahead of the server's.`
      : `The phone's time is ${lengthText(tooEarly)} before ${
          entry.table === 'fuel_sale_voids' ? 'the sale was made' : 'the shift or till opened'
        }.`;
  return {
    code: RECORD_TIME,
    reason: [
      `${why} The records of ${what} count and keep the phone's time. Check the clock and the times.`,
      other?.reason,
    ]
      .filter(Boolean)
      .join(' '),
  };
}
