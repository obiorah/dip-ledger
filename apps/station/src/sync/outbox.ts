import { t } from '../i18n';
import {
  CREATOR_CHANGED,
  FROM_REVOKED_DEVICE,
  syncUploadEntry,
  type SyncDecisions,
  type SyncUploadEntry,
  type SyncUploadResponse,
} from '@dip-ledger/contracts';
import { correctedTime, isUuidV7 } from '@dip-ledger/domain';

// DEV-03 / DEV-05 / DEV-09: what the app does with its local queue of changes, apart from the
// database itself, so it can be tested without native SQLite.

/** Who made a local change and when; stored with the change (PowerSync `_metadata`). */
export interface ChangeMetadata {
  /** Stable across retries: the server applies a change once per opId (DEV-05). */
  opId: string;
  /** When it was made: device time corrected with the last known clock offset (DEV-04), ISO 8601. */
  createdAt: string;
  /** The staff member signed in when it was made: the audit actor (DEV-03). */
  createdBy: string;
}

/** The parts of a PowerSync queued change (CrudEntry) the upload needs. */
export interface QueuedChange {
  clientId: number;
  id: string;
  op: 'PUT' | 'PATCH' | 'DELETE';
  table: string;
  opData?: Record<string, unknown>;
  metadata?: string;
}

/** A change the server refused or held, kept on the device for a manager (DEV-09). Never dropped. */
export interface AttentionItem {
  opId: string;
  table: string;
  recordId: string;
  code: string;
  reason: string;
  createdAt: string;
  createdBy: string;
  /** The change itself, as JSON, so nothing is lost. */
  data: string;
}

/**
 * DEV-04: a change is stamped with server-corrected time (the device clock plus its offset from the
 * last sync), so time-based rules on the server see when it really happened.
 */
export function newMetadata(
  createdBy: string,
  deviceNow: Date,
  opId: string,
  clockOffsetMs: number | null = null,
): ChangeMetadata {
  return {
    opId,
    createdAt: new Date(correctedTime(deviceNow.getTime(), clockOffsetMs)).toISOString(),
    createdBy,
  };
}

/**
 * Turns queued changes into the upload body. A change without readable metadata cannot have been
 * made through `save` and is sent as made now by `fallbackCreator`, with a stable opId from its
 * queue position, so the server still records it and its refusal reaches "needs attention".
 */
export function toUploadEntries(
  changes: readonly QueuedChange[],
  fallbackCreator: string,
  now: Date,
): SyncUploadEntry[] {
  return changes.map((change) => {
    const meta = readMetadata(change.metadata);
    return {
      opId: meta?.opId ?? `queue-${change.table}-${change.id}-${change.clientId}`,
      op: change.op,
      table: change.table,
      id: change.id,
      data: change.opData ?? {},
      createdAt: meta?.createdAt ?? now.toISOString(),
      createdBy: meta?.createdBy ?? fallbackCreator,
    };
  });
}

/**
 * DEV-06 (ADR 0010): how many changes at the head of the queue say who made them. While nobody is
 * signed in there is no one to name instead, so the upload stops before the first that does not;
 * it and everything after it wait for the next sign-in, which names the person signed in.
 */
export function withRecordedCreator(changes: readonly QueuedChange[]): number {
  const index = changes.findIndex(
    (change) =>
      !syncUploadEntry.shape.createdBy.safeParse(readMetadata(change.metadata)?.createdBy).success,
  );
  return index === -1 ? changes.length : index;
}

/** The refused changes of an upload, to keep in "needs attention" (DEV-09). */
export function attentionFrom(
  sent: readonly SyncUploadEntry[],
  response: SyncUploadResponse,
): AttentionItem[] {
  const byOp = new Map(sent.map((entry) => [entry.opId, entry]));
  const items: AttentionItem[] = [];
  for (const result of response.results) {
    if (result.status !== 'rejected' && result.status !== 'held') continue;
    const entry = byOp.get(result.opId);
    if (!entry) continue;
    items.push({
      opId: entry.opId,
      table: entry.table,
      recordId: entry.id,
      code: result.code ?? 'REJECTED',
      reason:
        result.reason ??
        t(result.status === 'held' ? 'attention.held' : 'attention.refusedByServer'),
      createdAt: entry.createdAt,
      createdBy: entry.createdBy,
      data: JSON.stringify(entry.data),
    });
  }
  return items;
}

/**
 * A lost answer makes the retry come back as "duplicate", which does not say the change was refused
 * or held the first time. This puts the first outcome back, so it still reaches "needs attention".
 */
export function withFirstOutcome(
  response: SyncUploadResponse,
  decisions: SyncDecisions['decisions'],
): SyncUploadResponse {
  const first = new Map(decisions.map((decision) => [decision.opId, decision]));
  return {
    ...response,
    results: response.results.map((result) =>
      result.status === 'duplicate' ? (first.get(result.opId) ?? result) : result,
    ),
  };
}

/** Held for a manager to decide, rather than refused. */
export function isHeld(item: Pick<AttentionItem, 'code'>): boolean {
  return item.code === CREATOR_CHANGED || item.code === FROM_REVOKED_DEVICE;
}

/**
 * DEV-09: what managers' decisions change in the device's list. An approved change is on the server,
 * so it leaves the list; a refused one stays, with the manager's reason. One a manager marked dealt
 * with leaves it too (CTO, 28 Dec 2026), whatever became of it.
 */
export function settleHeld(decisions: SyncDecisions['decisions']): {
  approved: string[];
  refused: { opId: string; code: string; reason: string }[];
  dealt: string[];
} {
  return {
    approved: decisions.filter((d) => d.status === 'applied' && !d.dealtWith).map((d) => d.opId),
    dealt: decisions.filter((d) => d.dealtWith).map((d) => d.opId),
    refused: decisions
      .filter((d) => d.status === 'rejected' && !d.dealtWith)
      .map((d) => ({
        opId: d.opId,
        code: d.code ?? 'REJECTED',
        reason: d.reason ?? t('attention.refusedByManager'),
      })),
  };
}

function readMetadata(raw: string | undefined): ChangeMetadata | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ChangeMetadata>;
    if (
      typeof parsed.opId === 'string' &&
      typeof parsed.createdAt === 'string' &&
      typeof parsed.createdBy === 'string'
    ) {
      return { opId: parsed.opId, createdAt: parsed.createdAt, createdBy: parsed.createdBy };
    }
  } catch {
    // Not JSON: treat as missing.
  }
  return null;
}

/**
 * DEV-03: the statement that saves one record locally. Table and column names come from the app's
 * own schema, never from input, and are checked against it; values are always parameters.
 * DEV-05: the record's id is a UUIDv7 made on the device.
 */
export function insertStatement(
  schema: Readonly<Record<string, readonly string[]>>,
  table: string,
  id: string,
  values: Readonly<Record<string, unknown>>,
  metadata: ChangeMetadata,
): { sql: string; params: unknown[] } {
  const columns = schema[table];
  if (!columns) throw new Error(`${table} is not a local table`);
  if (!isUuidV7(id)) throw new Error(`${id} is not a UUIDv7 record id`);
  const names = Object.keys(values);
  for (const name of names) {
    if (!columns.includes(name)) throw new Error(`${table} has no column ${name}`);
  }
  const all = ['id', ...names, '_metadata'];
  return {
    sql: `INSERT INTO ${table} (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})`,
    params: [id, ...names.map((name) => values[name]), JSON.stringify(metadata)],
  };
}
