import { z } from 'zod';

// PLT-13: audit log search. Dates are ISO 8601 instants; `to` is exclusive.
export const auditLogQuery = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  userId: z.uuid().optional(),
  stationId: z.uuid().optional(),
  action: z.string().max(100).optional(),
  entityType: z.string().max(100).optional(),
  entityId: z.string().max(200).optional(),
  format: z.enum(['json', 'csv']).default('json'),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});
export type AuditLogQuery = z.infer<typeof auditLogQuery>;
