import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  deviceRegistrations,
  devices,
  eq,
  isNull,
  sessions,
  sql,
  stations,
  tenants,
  type TenantDatabase,
} from '@dip-ledger/db';
import { effectiveGrant, stationsWithPermission } from '@dip-ledger/domain';
import {
  DEVICE_QR_PREFIX,
  registrationCodeFrom,
  type CreateDeviceRegistrationInput,
  type DeviceRegistrationCode,
  type DeviceSummary,
  type RegisterDeviceInput,
  type RegisteredDevice,
} from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import type { TenantAuth } from '../common/http.js';
import { actorOf, assertStationExists, tenantContext } from '../staff/staff-access.js';
import { dropDevicePush } from '../notifications/push-tokens.js';
import { hashInviteCode, randomInviteCode, randomToken, sha256 } from '../auth/tokens.js';

/** DEV-01: registration codes expire after 15 minutes. */
const REGISTRATION_MINUTES = 15;

function invalidCode(): BadRequestException {
  // One answer for a wrong, used or expired code, so a caller learns nothing by guessing.
  return new BadRequestException({
    code: 'REGISTRATION_CODE_INVALID',
    message: 'This code is wrong, used or expired. Ask a manager for a new one.',
  });
}

/** DEV-01 device registration by QR or 8-character code; DEV-S4 listing and revoking devices. */
@Injectable()
export class DeviceRegistrationService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
  ) {}

  /** DEV-01: a manager makes a one-time code for one of their stations. */
  async createCode(
    auth: TenantAuth,
    input: CreateDeviceRegistrationInput,
  ): Promise<DeviceRegistrationCode> {
    if (!effectiveGrant(auth.assignments, 'device.register', input.stationId)) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'You can only register devices at your own stations',
      });
    }
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      // RLS hides other tenants' stations, so this is also the cross-tenant check.
      await assertStationExists(tx, input.stationId);
      await this.entitlements.assertWithinLimit(tx, 'devices');
      const expiresAt = new Date(Date.now() + REGISTRATION_MINUTES * 60_000);
      // Code hashes are unique across tenants; a clash (about 1 in 10^12) just draws again.
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = randomInviteCode();
        const [row] = await tx
          .insert(deviceRegistrations)
          .values({
            tenantId: auth.tenantId,
            stationId: input.stationId,
            name: input.name,
            codeHash: hashInviteCode(code),
            createdBy: auth.userId,
            expiresAt,
          })
          .onConflictDoNothing({ target: deviceRegistrations.codeHash })
          .returning({ id: deviceRegistrations.id });
        if (!row) continue;
        await this.audit.record(tx, actorOf(auth), {
          action: 'device.registration_code',
          entityType: 'device_registration',
          entityId: row.id,
          stationId: input.stationId,
          after: { name: input.name, expiresAt: expiresAt.toISOString() },
        });
        return {
          id: row.id,
          code,
          qrPayload: `${DEVICE_QR_PREFIX}${code}`,
          stationId: input.stationId,
          name: input.name,
          expiresAt: expiresAt.toISOString(),
        };
      }
      throw new Error('Could not draw a unique registration code');
    });
  }

  /**
   * DEV-01: the app redeems a code, scanned or typed, once. The device is bound to the code's tenant
   * and station and gets its credential, shown this once.
   */
  async register(input: RegisterDeviceInput): Promise<RegisteredDevice> {
    const codeHash = hashInviteCode(registrationCodeFrom(input.code));
    const tenantId = await this.db.tenantForRegistrationCode(codeHash);
    if (!tenantId) throw invalidCode();

    const registered = await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      // Consumed atomically: of two devices racing with one code, only one gets the row back.
      const [registration] = await tx
        .update(deviceRegistrations)
        .set({ usedAt: sql`now()` })
        .where(
          and(
            eq(deviceRegistrations.codeHash, codeHash),
            isNull(deviceRegistrations.usedAt),
            sql`${deviceRegistrations.expiresAt} > now()`,
          ),
        )
        .returning({
          id: deviceRegistrations.id,
          stationId: deviceRegistrations.stationId,
          name: deviceRegistrations.name,
          createdBy: deviceRegistrations.createdBy,
        });
      if (!registration) return null;

      const [station] = await tx
        .select({ name: stations.name })
        .from(stations)
        .where(and(eq(stations.id, registration.stationId), isNull(stations.archivedAt)));
      // Throwing rolls the use of the code back; the code stays unusable for an archived station.
      if (!station) throw invalidCode();
      await this.entitlements.assertWithinLimit(tx, 'devices');

      const secret = randomToken();
      const [device] = await tx
        .insert(devices)
        .values({
          tenantId,
          stationId: registration.stationId,
          name: registration.name,
          secretHash: sha256(secret),
        })
        .returning({ id: devices.id });
      if (!device) throw new Error('Device insert returned no row');
      await tx
        .update(deviceRegistrations)
        .set({ deviceId: device.id })
        .where(eq(deviceRegistrations.id, registration.id));
      const [tenant] = await tx.select({ name: tenants.name }).from(tenants);
      // The manager who made the code approved this device (DEV-S1).
      await this.audit.record(
        tx,
        { tenantId, userId: registration.createdBy, deviceId: device.id },
        {
          action: 'device.register',
          entityType: 'device',
          entityId: device.id,
          stationId: registration.stationId,
          after: { name: registration.name, registrationId: registration.id },
        },
      );
      return {
        tenantId,
        tenantName: tenant?.name ?? '',
        deviceId: device.id,
        deviceName: registration.name,
        stationId: registration.stationId,
        stationName: station.name,
        credential: `${tenantId}.${device.id}.${secret}`,
      };
    });
    if (!registered) throw invalidCode();
    return registered;
  }

  /** DEV-S4: the devices at the caller's stations, revoked ones included. */
  async list(auth: TenantAuth): Promise<DeviceSummary[]> {
    const where = stationsWithPermission(auth.assignments, 'device.register');
    const rows = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select({
          id: devices.id,
          name: devices.name,
          stationId: devices.stationId,
          stationName: stations.name,
          createdAt: devices.createdAt,
          revokedAt: devices.revokedAt,
          lastSyncedAt: devices.lastSyncedAt,
          clockOffsetMs: devices.clockOffsetMs,
          pendingUploads: devices.pendingUploads,
          appVersion: devices.appVersion,
          batteryPercent: devices.batteryPercent,
        })
        .from(devices)
        .innerJoin(stations, eq(stations.id, devices.stationId))
        .orderBy(stations.name, devices.name),
    );
    return rows
      .filter((row) => where === 'all' || where.includes(row.stationId))
      .map((row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
        lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
      }));
  }

  /**
   * DEV-S4: a revoked device can no longer sign anyone in, and its open sessions end now. The row and
   * its history stay. Revoking twice is a no-op.
   */
  async revoke(auth: TenantAuth, deviceId: string): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [device] = await tx
        .select({ id: devices.id, stationId: devices.stationId, revokedAt: devices.revokedAt })
        .from(devices)
        .where(eq(devices.id, deviceId));
      if (!device) throw new NotFoundException('No such device');
      if (!effectiveGrant(auth.assignments, 'device.revoke', device.stationId)) {
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          message: 'You can only revoke devices at your own stations',
        });
      }
      if (device.revokedAt) return;
      await tx
        .update(devices)
        .set({ revokedAt: sql`now()`, revokedBy: auth.userId })
        .where(eq(devices.id, device.id));
      await tx.delete(sessions).where(eq(sessions.deviceId, device.id));
      await dropDevicePush(tx, device.id);
      await this.audit.record(tx, actorOf(auth), {
        action: 'device.revoke',
        entityType: 'device',
        entityId: device.id,
        stationId: device.stationId,
      });
    });
  }
}
