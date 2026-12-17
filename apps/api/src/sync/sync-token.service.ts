import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { devices, eq, type TenantDatabase } from '@dip-ledger/db';
import type { SyncToken } from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { deviceRevoked } from '../device/device.service.js';
import { SYNC_AUDIENCE, SYNC_TOKEN_SECONDS, signJwt, type SyncSettings } from './sync-keys.js';

export const SYNC_SETTINGS = Symbol('SYNC_SETTINGS');

/**
 * DEV-02 / DEV-08: the PowerSync token for a staff member signed in on a registered device. Its
 * claims are what the sync config filters on (infra/powersync/sync-config.yaml): the device gets its
 * own tenant and station only. A web session gets no token: only station devices sync.
 */
@Injectable()
export class SyncTokenService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    @Inject(SYNC_SETTINGS) private readonly settings: SyncSettings,
  ) {}

  async issue(auth: TenantAuth, now = new Date()): Promise<SyncToken> {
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
        return row;
      },
    );
    // AuthGuard has already refused a removed device; this covers a removal in between.
    if (!device || device.revokedAt) throw deviceRevoked();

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
    };
  }
}
