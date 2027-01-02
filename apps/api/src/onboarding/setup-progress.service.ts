import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  and,
  eq,
  setupDismissals,
  sql,
  tenants,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import type { DismissSetupStepInput } from '@dip-ledger/contracts';
import {
  guideVideos,
  setupOpen,
  setupProgress,
  SETUP_STEPS,
  type FeatureKey,
  type SetupFacts,
  type SetupProgress,
  type SetupStepKey,
} from '@dip-ledger/domain';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';

/** BIL-08: a step the plan does not include is not asked for: its page would refuse every record. */
const STEP_FEATURE: Partial<Record<SetupStepKey, FeatureKey>> = {
  tanks: 'forecourt.shifts',
  pumps: 'forecourt.shifts',
  prices: 'forecourt.shifts',
  catalogue: 'mart.pos',
  first_shift: 'forecourt.shifts',
};

/** ONB-03, ONB-04: how far the business has set itself up, read from its own records each time. */
@Injectable()
export class SetupProgressService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
  ) {}

  progress(auth: TenantAuth): Promise<SetupProgress> {
    return this.db.withTenant(tenantContext(auth), (tx) => this.read(tx));
  }

  dismiss(auth: TenantAuth, input: DismissSetupStepInput): Promise<SetupProgress> {
    const step = SETUP_STEPS.find((key) => key === input.step);
    if (!step) throw new BadRequestException('There is no such setup step');
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const changed = input.dismissed
        ? await tx
            .insert(setupDismissals)
            .values({ tenantId: auth.tenantId, step, dismissedBy: auth.userId })
            .onConflictDoNothing()
            .returning({ step: setupDismissals.step })
        : await tx
            .delete(setupDismissals)
            .where(and(eq(setupDismissals.tenantId, auth.tenantId), eq(setupDismissals.step, step)))
            .returning({ step: setupDismissals.step });
      if (changed.length > 0) {
        await this.audit.record(tx, actorOf(auth), {
          action: input.dismissed ? 'setup.step_dismiss' : 'setup.step_restore',
          entityType: 'tenant',
          entityId: auth.tenantId,
          after: { step },
        });
      }
      return this.read(tx);
    });
  }

  private async read(tx: TenantTx): Promise<SetupProgress> {
    const dismissed = await tx.select({ step: setupDismissals.step }).from(setupDismissals);
    const keys = new Set(dismissed.map((row) => row.step as SetupStepKey));
    const { entitlements } = await this.entitlements.load(tx);
    const steps = setupProgress(await facts(tx), keys).filter(
      ({ key }) => !STEP_FEATURE[key] || entitlements.features[STEP_FEATURE[key]],
    );
    const videos = guideVideos(process.env.SETUP_GUIDE_VIDEOS);
    return {
      open: setupOpen(steps),
      steps: steps.map((step) => ({ ...step, videoUrl: videos.get(step.key) ?? null })),
    };
  }
}

async function facts(tx: TenantTx): Promise<SetupFacts> {
  const [tenant] = await tx
    .select({
      address: tenants.address,
      rcNumber: tenants.rcNumber,
      tin: tenants.tin,
      plannedStations: tenants.plannedStations,
    })
    .from(tenants);
  if (!tenant) throw new Error('The active tenant is not visible');
  const { plannedStations, ...business } = tenant;
  const { rows } = await tx.execute<{
    stations: SetupFacts['stations'];
    mart_items: number;
    other_staff: number;
    devices: number;
    closed_shifts: number;
  }>(sql`
    SELECT
      (SELECT coalesce(jsonb_agg(jsonb_build_object(
          'tanks', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'productId', t.product_id,
                'hasChart', EXISTS (SELECT 1 FROM tank_calibration_rows r WHERE r.tank_id = t.id))), '[]')
              FROM tanks t WHERE t.station_id = s.id AND t.archived_at IS NULL),
          'pumps', (SELECT count(*) FROM pumps p
              WHERE p.station_id = s.id AND p.archived_at IS NULL
                AND EXISTS (SELECT 1 FROM nozzles n WHERE n.pump_id = p.id AND n.archived_at IS NULL)),
          'pricedProductIds', (SELECT coalesce(jsonb_agg(DISTINCT c.product_id), '[]') FROM prices c
              WHERE (c.station_id IS NULL OR c.station_id = s.id) AND c.unit_id IS NULL
                AND c.cancelled_at IS NULL AND c.effective_at <= now()
                AND (c.ends_at IS NULL OR c.ends_at > now())))), '[]')
        FROM stations s WHERE s.archived_at IS NULL) AS stations,
      (SELECT count(*)::int FROM products WHERE kind <> 'fuel' AND archived_at IS NULL) AS mart_items,
      (SELECT count(*)::int FROM memberships WHERE deactivated_at IS NULL) - 1
        + (SELECT count(*)::int FROM invitations WHERE status = 'pending' AND expires_at > now()) AS other_staff,
      (SELECT count(*)::int FROM devices WHERE revoked_at IS NULL) AS devices,
      (SELECT count(*)::int FROM shifts WHERE status <> 'open') AS closed_shifts`);
  const row = rows[0]!;
  return {
    business,
    plannedStations,
    stations: row.stations,
    martItems: row.mart_items,
    otherStaff: Math.max(0, row.other_staff),
    devices: row.devices,
    closedShifts: row.closed_shifts,
  };
}
