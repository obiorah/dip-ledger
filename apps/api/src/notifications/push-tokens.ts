import { randomUUID } from 'node:crypto';
import {
  and,
  eq,
  memberships,
  ne,
  or,
  pushTokens,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import type { PushTokenInput } from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';

// NOT-07: which phones and browsers a person's push messages go to.

/** Registering again on the same device or in the same browser replaces what was there, whoever's it was. */
export async function keepPushToken(
  tx: TenantTx,
  auth: TenantAuth,
  input: PushTokenInput,
): Promise<void> {
  const token = input.kind === 'app' ? input.token : input.endpoint;
  const row = {
    userId: auth.userId,
    sessionId: auth.sessionId,
    updatedAt: new Date(),
    ...(input.kind === 'app'
      ? { kind: 'expo' as const, deviceId: auth.deviceId, p256dh: null, auth: null }
      : { kind: 'web' as const, deviceId: null, p256dh: input.keys.p256dh, auth: input.keys.auth }),
  };
  if (auth.deviceId && input.kind === 'app')
    await tx
      .delete(pushTokens)
      .where(and(eq(pushTokens.deviceId, auth.deviceId), ne(pushTokens.token, token)));
  await tx
    .insert(pushTokens)
    .values({ id: randomUUID(), tenantId: auth.tenantId, token, ...row })
    .onConflictDoUpdate({ target: [pushTokens.tenantId, pushTokens.token], set: row });
}

/** The person turned it off in this browser. Only their own. */
export async function dropBrowser(tx: TenantTx, userId: string, endpoint: string): Promise<void> {
  await tx
    .delete(pushTokens)
    .where(and(eq(pushTokens.userId, userId), eq(pushTokens.token, endpoint)));
}

/** The device was removed, or someone else signed in on it. */
export async function dropDevicePush(
  tx: TenantTx,
  deviceId: string,
  exceptUserId?: string,
): Promise<void> {
  await tx
    .delete(pushTokens)
    .where(
      and(
        eq(pushTokens.deviceId, deviceId),
        exceptUserId ? ne(pushTokens.userId, exceptUserId) : undefined,
      ),
    );
}

/** PLT-10: someone who has left gets nothing more. */
export async function dropPersonPush(tx: TenantTx, userId: string): Promise<void> {
  await tx.delete(pushTokens).where(eq(pushTokens.userId, userId));
}

/**
 * Signing out: nothing more goes to this browser or device. A browser may have been turned on in several of
 * the person's businesses during one session (PLT-08), so each of them is looked at.
 */
export async function dropSessionPush(
  db: TenantDatabase,
  session: { id: string; userId: string; deviceId: string | null },
): Promise<void> {
  const { userId } = session;
  const tenants = await db.withUser(userId, (tx) =>
    tx.select({ id: memberships.tenantId }).from(memberships).where(eq(memberships.userId, userId)),
  );
  for (const { id: tenantId } of tenants)
    await db.withTenant({ tenantId, userId }, (tx) =>
      tx
        .delete(pushTokens)
        .where(
          and(
            eq(pushTokens.userId, userId),
            or(
              eq(pushTokens.sessionId, session.id),
              session.deviceId ? eq(pushTokens.deviceId, session.deviceId) : undefined,
            ),
          ),
        ),
    );
}
