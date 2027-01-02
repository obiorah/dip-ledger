import { randomUUID } from 'node:crypto';
import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  and,
  devices,
  eq,
  isNull,
  memberships,
  pinLockouts,
  sessions,
  sql,
  staffPins,
  tenants,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  DEVICE_SESSION_MS,
  isSimplePin,
  MAX_FAILED_PINS,
  type Permission,
} from '@dip-ledger/domain';
import { DEVICE_REVOKED, type ChangePinInput, type DeviceSignInInput } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { AuditService } from '../audit/audit.service.js';
import type { ApiRequest, TenantAuth } from '../common/http.js';
import { activeAssignments, assertNotSimplePin, permissionsAt } from '../staff/staff-access.js';
import { dropDevicePush, dropPersonPush } from '../notifications/push-tokens.js';
import { hashPin, randomToken, sameDigest, sha256, verifyPin } from '../auth/tokens.js';

/** Header a registered device sends to sign staff in: `<tenant id>.<device id>.<secret>`. */
export const DEVICE_CREDENTIAL_HEADER = 'x-device-credential';

// PLT-05: a device session lives 12 hours on the server (DEVICE_SESSION_MS); the device locks sooner when idle.
// Using it never extends it: migration 0027 keeps Better Auth's refresh from moving its end.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DeviceCredential {
  tenantId: string;
  deviceId: string;
  secret: string;
}

export interface DeviceSession {
  token: string;
  expiresAt: string;
  /** DEV-07: when the server made the session, so the device can reset when it last saw the time. */
  serverTime: string;
  /** DEV-03: the device names this user as the creator of what they record offline. */
  userId: string;
  staffNumber: string;
  name: string;
  /** PLT-06: the app must ask for a new PIN before anything else. */
  mustChangePin: boolean;
  /**
   * PLT-05 (CTO, 2 Jan 2027): this PIN was chosen before the rule of isSimplePin. The app asks for a new one now, while
   * it has a connection, and keeps its offline copy: the PIN works until another is set.
   */
  pinTooSimple: boolean;
  /** PLT-07: the tenant's idle timeout for shared devices. */
  idleMinutes: number;
  /** What they may do at the device's station, so the app can hide the rest. */
  permissions: Permission[];
}

export function deviceCredentialFrom(request: ApiRequest): DeviceCredential {
  const raw = request.headers[DEVICE_CREDENTIAL_HEADER];
  const [tenantId, deviceId, secret] = (typeof raw === 'string' ? raw : '').split('.');
  if (!tenantId || !deviceId || !secret || !UUID.test(tenantId) || !UUID.test(deviceId)) {
    throw new UnauthorizedException('This device is not registered');
  }
  return { tenantId, deviceId, secret };
}

/** DEV-02: the answer to any call from a removed device. The app wipes its tenant data on it. */
export function deviceRevoked(): UnauthorizedException {
  return new UnauthorizedException({
    code: DEVICE_REVOKED,
    message: 'This device has been removed',
  });
}

/**
 * The device the credential names, revoked or not, or null when there is no such device or the
 * secret is wrong. Runs in the credential's tenant.
 */
export async function findDevice(tx: TenantTx, credential: DeviceCredential) {
  const [device] = await tx
    .select({
      id: devices.id,
      stationId: devices.stationId,
      secretHash: devices.secretHash,
      revokedAt: devices.revokedAt,
    })
    .from(devices)
    .where(eq(devices.id, credential.deviceId));
  if (!device || !sameDigest(device.secretHash, sha256(credential.secret))) return null;
  return device;
}

class PinLockedException extends HttpException {
  constructor() {
    super(
      {
        code: 'PIN_LOCKED',
        message: 'Too many wrong PINs on this device. Ask a manager to unlock you.',
      },
      HttpStatus.LOCKED,
    );
  }
}

/** PLT-05 to PLT-07: staff sign-in on a registered shared device. */
@Injectable()
export class DeviceService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  /**
   * The device row, if the credential is right and the device not revoked. Runs in the device's
   * tenant. A removed device that proves its secret is told so (DEV-02), so the app wipes itself.
   */
  async assertDevice(tx: TenantTx, credential: DeviceCredential) {
    const device = await findDevice(tx, credential);
    if (!device) throw new UnauthorizedException('This device is not registered');
    if (device.revokedAt) throw deviceRevoked();
    return device;
  }

  /** PLT-05: staff number and PIN. Five wrong PINs lock that person on this device. */
  async signIn(credential: DeviceCredential, input: DeviceSignInInput, userAgent?: string) {
    const outcome = await this.db.withTenant(
      { tenantId: credential.tenantId, userId: null },
      async (tx): Promise<DeviceSession | 'wrong' | 'locked' | 'no-access'> => {
        const device = await this.assertDevice(tx, credential);
        const [person] = await tx
          .select({
            membershipId: memberships.id,
            userId: memberships.userId,
            staffNumber: memberships.staffNumber,
            name: users.name,
            pinHash: staffPins.pinHash,
            mustChange: staffPins.mustChange,
          })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .innerJoin(staffPins, eq(staffPins.membershipId, memberships.id))
          .where(
            and(eq(memberships.staffNumber, input.staffNumber), isNull(memberships.deactivatedAt)),
          );
        // Same answer for an unknown staff number as for a wrong PIN.
        if (!person) return 'wrong';

        const wrong = await this.wrongPin(tx, {
          actor: { tenantId: credential.tenantId, userId: null, deviceId: device.id },
          membershipId: person.membershipId,
          stationId: device.stationId,
          pin: input.pin,
          pinHash: person.pinHash,
          failedOffline: input.failedOffline ?? 0,
        });
        if (wrong) return wrong;

        // ROLE-01: the person needs a role at this device's station (or company-wide).
        const assignments = await activeAssignments(tx, person.membershipId);
        // PLT-05: staff need a role at the device's station, or a company-wide one (CTO decision, 16 Dec 2026).
        if (!assignments.some((a) => a.stationId === null || a.stationId === device.stationId)) {
          return 'no-access';
        }

        // NOT-07: a colleague who left without signing out, or while offline, is not told things here.
        await dropDevicePush(tx, device.id, person.userId);
        const [tenant] = await tx.select({ idle: tenants.deviceIdleMinutes }).from(tenants);
        const token = await this.createSession(tx, {
          userId: person.userId,
          tenantId: credential.tenantId,
          deviceId: device.id,
          userAgent,
        });
        await this.audit.record(
          tx,
          { tenantId: credential.tenantId, userId: person.userId, deviceId: device.id },
          {
            action: 'device.sign_in',
            entityType: 'membership',
            entityId: person.membershipId,
            stationId: device.stationId,
          },
        );
        return {
          ...token,
          userId: person.userId,
          staffNumber: person.staffNumber ?? input.staffNumber,
          name: person.name,
          mustChangePin: person.mustChange,
          pinTooSimple: isSimplePin(input.pin),
          idleMinutes: tenant?.idle ?? 5,
          permissions: permissionsAt(assignments, device.stationId),
        };
      },
    );
    // Thrown after the transaction so the failed-attempt count is kept.
    if (outcome === 'wrong')
      throw new UnauthorizedException({ code: 'WRONG_PIN', message: 'Wrong staff number or PIN' });
    if (outcome === 'locked') throw new PinLockedException();
    if (outcome === 'no-access') {
      throw new ForbiddenException({
        code: 'NOT_AT_STATION',
        message: 'You have no role at this station',
      });
    }
    return outcome;
  }

  /**
   * PLT-05: checks a PIN and counts a wrong one; the fifth locks the person on this device. The count is locked while
   * the PIN is checked, so PINs sent at the same moment are counted one after the other.
   */
  private async wrongPin(
    tx: TenantTx,
    of: {
      actor: { tenantId: string; userId: string | null; deviceId: string };
      membershipId: string;
      stationId: string;
      pin: string;
      pinHash: string;
      failedOffline: number;
    },
  ): Promise<'wrong' | 'locked' | null> {
    const here = and(
      eq(pinLockouts.membershipId, of.membershipId),
      eq(pinLockouts.deviceId, of.actor.deviceId),
    );
    await tx
      .insert(pinLockouts)
      .values({
        tenantId: of.actor.tenantId,
        membershipId: of.membershipId,
        deviceId: of.actor.deviceId,
        failedCount: 0,
      })
      .onConflictDoNothing();
    const [lockout] = await tx.select().from(pinLockouts).where(here).for('update');
    if (!lockout || lockout.lockedAt) return 'locked';

    // DEV-07: wrong PINs typed while the device was offline count first. Five in all lock the
    // person, even if the PIN is right this time.
    const before = lockout.failedCount + of.failedOffline;
    const lockedOffline = before >= MAX_FAILED_PINS;
    if (!lockedOffline && (await verifyPin(of.pin, of.pinHash))) {
      if (lockout.failedCount > 0)
        await tx.update(pinLockouts).set({ failedCount: 0, updatedAt: new Date() }).where(here);
      return null;
    }
    const failed = lockedOffline ? before : before + 1;
    const locked = failed >= MAX_FAILED_PINS;
    await tx
      .update(pinLockouts)
      .set({ failedCount: failed, lockedAt: locked ? new Date() : null, updatedAt: new Date() })
      .where(here);
    if (!locked) return 'wrong';
    await this.audit.record(tx, of.actor, {
      action: 'pin.locked',
      entityType: 'membership',
      entityId: of.membershipId,
      stationId: of.stationId,
      reason: lockedOffline
        ? `${MAX_FAILED_PINS} wrong PINs, the last while the device was offline`
        : `${MAX_FAILED_PINS} wrong PINs`,
    });
    return 'locked';
  }

  /** A Better Auth session row for the device. The bearer plugin accepts the plain token. */
  async createSession(
    tx: TenantTx,
    input: { userId: string; tenantId: string; deviceId: string; userAgent?: string },
  ): Promise<{ token: string; expiresAt: string; serverTime: string }> {
    const token = randomToken();
    const serverTime = new Date();
    const expiresAt = new Date(serverTime.getTime() + DEVICE_SESSION_MS);
    await tx.insert(sessions).values({
      id: randomUUID(),
      token,
      userId: input.userId,
      expiresAt,
      activeTenantId: input.tenantId,
      deviceId: input.deviceId,
      userAgent: input.userAgent ?? null,
    });
    return { token, expiresAt: expiresAt.toISOString(), serverTime: serverTime.toISOString() };
  }

  /** PLT-06: the staff member chooses a new PIN, required after a manager's reset. */
  async changePin(auth: TenantAuth, input: ChangePinInput): Promise<void> {
    const { deviceId } = auth;
    if (!deviceId) throw new ForbiddenException('Change your PIN on a registered device');
    assertNotSimplePin(input.newPin);
    const wrong = await this.db.withTenant(
      { tenantId: auth.tenantId, userId: auth.userId },
      async (tx) => {
        const [pin] = await tx
          .select()
          .from(staffPins)
          .where(eq(staffPins.membershipId, auth.membershipId));
        if (!pin) return 'wrong';
        const [device] = await tx
          .select({ stationId: devices.stationId })
          .from(devices)
          .where(eq(devices.id, deviceId));
        const refusal = await this.wrongPin(tx, {
          actor: { tenantId: auth.tenantId, userId: auth.userId, deviceId },
          membershipId: auth.membershipId,
          stationId: device!.stationId,
          pin: input.currentPin,
          pinHash: pin.pinHash,
          failedOffline: 0,
        });
        if (refusal) return refusal;
        await tx
          .update(staffPins)
          .set({
            pinHash: await hashPin(input.newPin),
            mustChange: false,
            setAt: new Date(),
            setBy: auth.userId,
          })
          .where(eq(staffPins.id, pin.id));
        await this.audit.record(
          tx,
          { tenantId: auth.tenantId, userId: auth.userId, deviceId: auth.deviceId },
          { action: 'pin.change', entityType: 'membership', entityId: auth.membershipId },
        );
        return null;
      },
    );
    if (wrong === 'locked') throw new PinLockedException();
    if (wrong)
      throw new UnauthorizedException({ code: 'WRONG_PIN', message: 'The current PIN is wrong' });
  }
}

/** Ends the user's sessions and push messages in one tenant (PLT-10). Sessions are global rows keyed by active tenant. */
export async function endSessionsInTenant(
  tx: TenantTx,
  userId: string,
  tenantId: string,
): Promise<void> {
  await tx.execute(
    sql`DELETE FROM sessions WHERE user_id = ${userId} AND active_tenant_id = ${tenantId}`,
  );
  await dropPersonPush(tx, userId);
}
