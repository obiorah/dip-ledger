import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
  and,
  eq,
  platformAdmins,
  sha256,
  sql,
  type ConsoleDatabase,
  type ConsoleTx,
} from '@dip-ledger/db';
import { toHeaders, type ApiRequest } from '../common/http.js';
import { MailService } from '../mail/mail.service.js';
import type { PlatformAdmin } from './admin-log.js';
import { CONSOLE_DATABASE } from './console-database.js';
import { countFailure, PLATFORM_AUTH, type PlatformAuth } from './platform-auth.js';

export const CODE_USED = {
  code: 'CODE_USED',
  message: 'This code was already used. Wait for the next one.',
};

/** RFC 6238: a code works once. Somebody who watched it being typed cannot use it again. */
export async function useCode(tx: ConsoleTx, adminId: string, code: string): Promise<boolean> {
  const hash = sha256(`${adminId}:${code}`);
  const used = await tx
    .update(platformAdmins)
    .set({ lastCodeHash: hash })
    .where(
      and(
        eq(platformAdmins.id, adminId),
        sql`${platformAdmins.lastCodeHash} IS DISTINCT FROM ${hash}`,
      ),
    )
    .returning({ id: platformAdmins.id });
  return used.length > 0;
}

/** ADR 0032: the signed-in admin shows again that it is them, with the password and a new code. */
@Injectable()
export class StepUp {
  constructor(
    @Inject(PLATFORM_AUTH) private readonly auth: PlatformAuth | null,
    @Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null,
    private readonly mail: MailService,
  ) {}

  async confirm(
    request: ApiRequest,
    admin: PlatformAdmin,
    { password, code }: { password: string; code: string },
  ): Promise<void> {
    const database = this.database!;
    const headers = toHeaders(request.headers);
    const [row] = await database.tx((tx) =>
      tx
        .select({ lockedUntil: platformAdmins.lockedUntil })
        .from(platformAdmins)
        .where(eq(platformAdmins.id, admin.adminId)),
    );
    if (row?.lockedUntil && row.lockedUntil > new Date())
      throw new ForbiddenException({
        code: 'ACCOUNT_LOCKED',
        message: 'Too many failed attempts. Try again in 15 minutes.',
      });
    try {
      await this.auth!.api.verifyPassword({ body: { password }, headers });
      await this.auth!.api.verifyTOTP({ body: { code }, headers });
    } catch {
      // The same count as signing in, so a stolen session cannot guess its way through.
      await countFailure(database.db, this.mail, admin.email);
      throw new ForbiddenException({
        code: 'NOT_CONFIRMED',
        message: 'The password or the code is not right. Nothing was changed.',
      });
    }
    const fresh = await database.tx(async (tx) => {
      await tx
        .update(platformAdmins)
        .set({ failedSignInCount: 0 })
        .where(eq(platformAdmins.id, admin.adminId));
      return useCode(tx, admin.adminId, code);
    });
    if (!fresh) throw new ForbiddenException(CODE_USED);
  }
}
