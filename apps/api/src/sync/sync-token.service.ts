import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
  desc,
  deviceEntitlementSyncs,
  devices,
  eq,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import type { SyncToken, SyncTokenInput } from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { deviceRevoked } from '../device/device.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { drumsToOpen, tillDeviceInfo } from '../mart/till-device.js';
import { shopTillCards } from '../mart/till-terminals.js';
import { terminalNotes } from '../forecourt/shifts/terminal-changes.js';
import { minimumAppVersionNow } from './app-version.js';
import { SYNC_AUDIENCE, SYNC_TOKEN_SECONDS, signJwt, type SyncSettings } from './sync-keys.js';

export const SYNC_SETTINGS = Symbol('SYNC_SETTINGS');

/**
 * DEV-02 / DEV-08: the PowerSync token for a staff member signed in on a registered device. Its
 * claims are what the sync config filters on (infra/powersync/sync-config.yaml): the device gets its
 * own tenant and station only. A web session gets no token: only station devices sync.
 */
/** What device_entitlement_syncs notes beside the features when the device was told (BR-SUB-03). */
export const READ_ONLY_KEY = 'subscription.read_only';

@Injectable()
export class SyncTokenService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    @Inject(SYNC_SETTINGS) private readonly settings: SyncSettings,
    private readonly entitlements: EntitlementService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * DEV-04 / DEV-S3 / DEV-10: also records when the device last synced and its clock offset from server time
   * (server time minus the device time it sent; the network delay is small beside the 5-minute
   * warning). The device works out its own offset from the serverTime in the answer.
   */
  async issue(
    auth: TenantAuth,
    input: SyncTokenInput = { understands: [] },
    now = new Date(),
  ): Promise<SyncToken> {
    const deviceId = auth.deviceId;
    if (!deviceId) {
      throw new ForbiddenException({
        code: 'DEVICE_ONLY',
        message: 'Only a registered station device can sync',
      });
    }
    const device = await this.db.withTenant(
      { tenantId: auth.tenantId, userId: auth.userId },
      async (tx) => {
        const [row] = await tx
          .select({ stationId: devices.stationId, revokedAt: devices.revokedAt })
          .from(devices)
          .where(eq(devices.id, deviceId));
        if (!row || row.revokedAt) return null;
        await tx
          .update(devices)
          .set({
            lastSyncedAt: now,
            ...(input.deviceTime
              ? { clockOffsetMs: now.getTime() - Date.parse(input.deviceTime) }
              : {}),
            // DEV-10: pending uploads, app version and battery, as the device reports them.
            ...input.status,
          })
          .where(eq(devices.id, deviceId));
        const current = await this.entitlements.load(tx);
        const features: Record<string, boolean> = { ...current.entitlements.features };
        // BR-SUB-03: a device counts as told only if its app says it can show it, and has kept it: this answer may
        // never arrive. What a device records before that stays accepted and flagged.
        const told =
          current.readOnly &&
          input.understands.includes('read_only') &&
          input.stored?.readOnly === true;
        await this.recordHandOver(tx, auth.tenantId, deviceId, features, told, input.stored);
        return {
          stationId: row.stationId,
          features,
          readOnly: current.readOnly,
          minimumAppVersion: await minimumAppVersionNow(tx, now),
          mart: await tillDeviceInfo(tx, deviceId),
          drums: features['mart.pos'] ? await drumsToOpen(tx) : [],
          terminalNotes: await terminalNotes(tx, row.stationId),
          shopTills: features['mart.pos'] ? await shopTillCards(tx, row.stationId) : [],
        };
      },
    );
    // AuthGuard has already refused a removed device; this covers a removal in between.
    if (!device) throw deviceRevoked();
    // SHF-14: every device asks for a token at least every few minutes while it is online.
    this.notifications.checkShifts(auth.tenantId);

    const issuedAt = Math.floor(now.getTime() / 1000);
    const expiresAt = issuedAt + SYNC_TOKEN_SECONDS;
    const token = signJwt(this.settings, {
      sub: auth.userId,
      aud: SYNC_AUDIENCE,
      iat: issuedAt,
      exp: expiresAt,
      tenant_id: auth.tenantId,
      station_ids: [device.stationId],
      user_id: auth.userId,
      device_id: deviceId,
    });
    return {
      token,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
      endpoint: this.settings.endpoint,
      features: device.features,
      readOnly: device.readOnly,
      serverTime: now.toISOString(),
      minimumAppVersion: device.minimumAppVersion,
      ...(device.mart ? { mart: device.mart } : {}),
      drums: device.drums,
      terminalNotes: device.terminalNotes,
      shopTills: device.shopTills,
    };
  }

  /**
   * BR-SUB-09: notes what this device knows of the entitlements when that differs from what it last knew, so an
   * upload can tell whether the device knew a feature was gone. A feature counts as gone once the device says it has
   * kept that; an older build says nothing of what it keeps, and counts as told with the answer.
   */
  private async recordHandOver(
    tx: TenantTx,
    tenantId: string,
    deviceId: string,
    current: Record<string, boolean>,
    readOnly: boolean,
    stored: SyncTokenInput['stored'],
  ): Promise<void> {
    const [last] = await tx
      .select({ features: deviceEntitlementSyncs.features })
      .from(deviceEntitlementSyncs)
      .where(eq(deviceEntitlementSyncs.deviceId, deviceId))
      .orderBy(desc(deviceEntitlementSyncs.syncedAt))
      .limit(1);
    const features = { ...current };
    if (stored)
      for (const key of Object.keys(features))
        if (!features[key] && last?.features[key] && stored.features[key] !== false)
          features[key] = true;
    if (readOnly) features[READ_ONLY_KEY] = true;
    if (last && sameFeatures(last.features, features)) return;
    await tx.insert(deviceEntitlementSyncs).values({ tenantId, deviceId, features });
  }
}

function sameFeatures(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if (Boolean(a[key]) !== Boolean(b[key])) return false;
  return true;
}
