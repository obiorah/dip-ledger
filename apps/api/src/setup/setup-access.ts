import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { and, eq, isNull, stations, type TenantTx } from '@dip-ledger/db';
import {
  effectiveGrant,
  stationsWithPermission,
  type FeatureKey,
  type Permission,
} from '@dip-ledger/domain';
import type { TenantAuth } from '../common/http.js';
import type { EntitlementService } from '../auth/entitlement.service.js';

// Shared checks for station setup, the catalogue and prices (SET-01 to SET-14).

/** As it goes into JSON (responses and audit entries): a bigint as its digits. */
export function plain<T>(value: T): unknown {
  return JSON.parse(
    JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

export function refuse(code: string, message: string): never {
  throw new ConflictException({ code, message });
}

/**
 * The matrix gives station managers and accountants station.setup to look only, so holding it is not
 * enough to change anything.
 */
export function maySetUp(auth: TenantAuth, stationId: string | null): boolean {
  const grant = effectiveGrant(auth.assignments, 'station.setup', stationId);
  return grant !== null && grant.qualifier !== 'view_only';
}

export function assertMaySetUp(auth: TenantAuth, stationId: string | null): void {
  if (maySetUp(auth, stationId)) return;
  throw new ForbiddenException({
    code: 'PERMISSION_DENIED',
    message: 'You can look at station setup but not change it',
  });
}

/** The caller may use the permission at this station; a station they can't see does not exist for them. */
export function assertInScope(auth: TenantAuth, permission: Permission, stationId: string): void {
  const where = stationsWithPermission(auth.assignments, permission);
  if (where !== 'all' && !where.includes(stationId)) throw new NotFoundException('Not found');
}

/** SET-14: nothing is added to an archived station. RLS hides other tenants' stations. */
export async function assertActiveStation(tx: TenantTx, stationId: string): Promise<void> {
  const [station] = await tx
    .select({ id: stations.id })
    .from(stations)
    .where(and(eq(stations.id, stationId), isNull(stations.archivedAt)));
  if (!station) throw new NotFoundException('No such station');
}

/** BIL-08, where the feature depends on the record and @RequireEntitlement can't know it. */
export async function assertFeature(
  tx: TenantTx,
  entitlements: EntitlementService,
  feature: FeatureKey,
): Promise<void> {
  const { entitlements: current } = await entitlements.load(tx);
  if (current.features[feature]) return;
  throw new ForbiddenException({
    code: 'FEATURE_NOT_IN_PLAN',
    message: `Your plan does not include ${feature}`,
  });
}

/** Runs a transaction; a broken unique constraint becomes a 409 with its message. */
export async function withClearConflicts<T>(
  messages: Record<string, string>,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const cause = (error as { cause?: { code?: string; constraint?: string } }).cause;
    const message = cause?.code === '23505' && cause.constraint && messages[cause.constraint];
    if (message) refuse('ALREADY_EXISTS', message);
    throw error;
  }
}

/** The before and after of an audit entry, with only the fields that changed. Null when none did. */
export function changes(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: unknown; after: unknown } | null {
  const [was, is] = [before, after].map((value) => plain(value) as Record<string, unknown>);
  const changed = Object.keys(is!).filter(
    (key) => JSON.stringify(was![key]) !== JSON.stringify(is![key]),
  );
  if (changed.length === 0) return null;
  const pick = (row: Record<string, unknown>) =>
    Object.fromEntries(changed.map((key) => [key, row[key] ?? null]));
  return { before: pick(was!), after: pick(is!) };
}

/** SET-14: the archive date to write, keeping the first one. Nothing when it was not asked for. */
export function archiving(archived: boolean | undefined, current: Date | null) {
  if (archived === undefined) return {};
  return { archivedAt: archived ? (current ?? new Date()) : null };
}
