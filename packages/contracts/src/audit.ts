import { z } from 'zod';

/**
 * PLT-13: where a page of the audit log starts, as the server wrote it: the entry's server time to the
 * microsecond and its seq. Paging by these two, not by an offset, keeps the pages still while new entries
 * are added.
 */
export const auditCursor = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z~\d{1,19}$/, 'Not an audit log page.')
  // A date that does not exist (2026-99-99) or a seq past bigint is a bad request, not a database error.
  .refine(isRealCursor, 'Not an audit log page.');

const MAX_SEQ = 9_223_372_036_854_775_807n;

function isRealCursor(cursor: string): boolean {
  const [at = '', seq = ''] = cursor.split('~');
  // The pattern above reports any other shape; zod runs this check too.
  if (!/^\d{1,19}$/.test(seq)) return false;
  const seconds = at.slice(0, 19);
  const date = new Date(`${seconds}Z`);
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 19) === seconds &&
    BigInt(seq) <= MAX_SEQ
  );
}

/** PLT-13: entries on one page of the audit log on screen. */
export const AUDIT_PAGE = 50;

// PLT-13: audit log search. Dates are ISO 8601 instants; `to` is exclusive.
export const auditLogQuery = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    userId: z.uuid().optional(),
    stationId: z.uuid().optional(),
    action: z.string().max(100).optional(),
    entityType: z.string().max(100).optional(),
    entityId: z.string().max(200).optional(),
    format: z.enum(['json', 'csv']).default('json'),
    /** The page of entries older than this one (Older). */
    before: auditCursor.optional(),
    /** The page of entries newer than this one (Newer). */
    after: auditCursor.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(AUDIT_PAGE),
  })
  .refine((query) => !(query.before && query.after), {
    message: 'Ask for older or newer entries, not both.',
  });
export type AuditLogQuery = z.infer<typeof auditLogQuery>;
