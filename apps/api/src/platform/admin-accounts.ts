import { randomBytes } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import {
  eq,
  platformAdminAccounts,
  platformAdmins,
  platformAdminSessions,
  platformAdminTwoFactors,
  type ConsoleDatabase,
  type ConsoleTx,
} from '@dip-ledger/db';
import { logAdmin } from './admin-log.js';

// ADM-01: who the platform admins are is decided on the server, by a command (cli.ts), never by a web page.

const newPassword = () => randomBytes(15).toString('base64url');

/** Makes an admin and returns the password to hand over. At the first sign-in they set up their code app. */
export async function addAdmin(
  database: ConsoleDatabase,
  { email, name }: { email: string; name: string },
): Promise<string> {
  const password = newPassword();
  const hash = await hashPassword(password);
  await database.tx(async (tx) => {
    const [admin] = await tx
      .insert(platformAdmins)
      .values({ email: email.trim().toLowerCase(), name: name.trim() })
      .returning({ id: platformAdmins.id });
    await tx.insert(platformAdminAccounts).values({
      accountId: admin!.id,
      providerId: 'credential',
      userId: admin!.id,
      password: hash,
    });
    await log(tx, 'admin.add', admin!.id, { email });
  });
  return password;
}

/** For a lost phone without recovery codes: a new password, no code app, signed out everywhere. */
export async function resetAdmin(database: ConsoleDatabase, email: string): Promise<string> {
  const password = newPassword();
  const hash = await hashPassword(password);
  await database.tx(async (tx) => {
    const id = await find(tx, email);
    await tx.delete(platformAdminSessions).where(eq(platformAdminSessions.userId, id));
    await tx.delete(platformAdminTwoFactors).where(eq(platformAdminTwoFactors.userId, id));
    await tx
      .update(platformAdmins)
      .set({
        twoFactorEnabled: false,
        lockedUntil: null,
        deactivatedAt: null,
        failedSignInCount: 0,
      })
      .where(eq(platformAdmins.id, id));
    await tx
      .update(platformAdminAccounts)
      .set({ password: hash })
      .where(eq(platformAdminAccounts.userId, id));
    await log(tx, 'admin.reset', id, { email });
  });
  return password;
}

/** Ends an admin's access at once. The account stays, as the log names it. */
export async function removeAdmin(database: ConsoleDatabase, email: string): Promise<void> {
  await database.tx(async (tx) => {
    const id = await find(tx, email);
    await tx.delete(platformAdminSessions).where(eq(platformAdminSessions.userId, id));
    await tx
      .update(platformAdmins)
      .set({ deactivatedAt: new Date() })
      .where(eq(platformAdmins.id, id));
    await log(tx, 'admin.remove', id, { email });
  });
}

async function find(tx: ConsoleTx, email: string): Promise<string> {
  const [admin] = await tx
    .select({ id: platformAdmins.id })
    .from(platformAdmins)
    .where(eq(platformAdmins.email, email.trim().toLowerCase()));
  if (!admin) throw new Error(`There is no platform admin ${email}.`);
  return admin.id;
}

const log = (tx: ConsoleTx, action: string, entityId: string, after: object) =>
  logAdmin(tx, null, { action, entityType: 'platform_admin', entityId, after });
