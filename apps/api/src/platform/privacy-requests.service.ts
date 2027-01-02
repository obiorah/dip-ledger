import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  privacyRequests,
  type ConsoleDatabase,
} from '@dip-ledger/db';
import { lagosDate, privacyRequestDaysLeft, privacyRequestDue } from '@dip-ledger/domain';
import type {
  PlatformPrivacyRequest,
  PlatformPrivacyRequests,
  PrivacyAnswerInput,
  PrivacyRequestInput,
} from '@dip-ledger/contracts';
import { logAdmin, type PlatformAdmin } from './admin-log.js';
import { CONSOLE_DATABASE } from './console-database.js';

/**
 * NFR-08: what people asked Dip Ledger about their personal data, until when each must be answered, and who did.
 * The console's log says that it happened, without the person's name: that log can never be changed.
 */
@Injectable()
export class PrivacyRequestsService {
  constructor(@Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null) {}

  read(now = new Date()): Promise<PlatformPrivacyRequests> {
    const shown = (row: typeof privacyRequests.$inferSelect): PlatformPrivacyRequest => ({
      id: row.id,
      kind: row.kind,
      personName: row.personName,
      contact: row.contact,
      business: row.business,
      details: row.details,
      receivedOn: row.receivedOn,
      dueOn: row.dueOn,
      daysLeft: row.answeredAt ? null : privacyRequestDaysLeft(row.dueOn, now),
      addedBy: row.createdByEmail,
      answeredAt: row.answeredAt?.toISOString() ?? null,
      answeredBy: row.answeredByEmail,
      answer: row.answer,
    });
    return this.database!.tx(async (tx) => ({
      open: (
        await tx
          .select()
          .from(privacyRequests)
          .where(isNull(privacyRequests.answeredAt))
          .orderBy(asc(privacyRequests.dueOn), asc(privacyRequests.createdAt))
      ).map(shown),
      answered: (
        await tx
          .select()
          .from(privacyRequests)
          .where(isNotNull(privacyRequests.answeredAt))
          .orderBy(desc(privacyRequests.answeredAt))
          .limit(200)
      ).map(shown),
    }));
  }

  async add(admin: PlatformAdmin, input: PrivacyRequestInput, now = new Date()): Promise<void> {
    if (input.receivedOn > lagosDate(now))
      throw new BadRequestException({
        code: 'INVALID_INPUT',
        message: 'The day it came in is still to come.',
      });
    const dueOn = privacyRequestDue(input.receivedOn);
    await this.database!.tx(async (tx) => {
      const [made] = await tx
        .insert(privacyRequests)
        .values({ ...input, dueOn, createdBy: admin.adminId, createdByEmail: admin.email })
        .returning({ id: privacyRequests.id });
      await logAdmin(tx, admin, {
        action: 'privacy_request.added',
        entityType: 'privacy_request',
        entityId: made!.id,
        after: { kind: input.kind, receivedOn: input.receivedOn, dueOn },
      });
    });
  }

  async answer(
    admin: PlatformAdmin,
    id: string,
    { answer }: PrivacyAnswerInput,
    now = new Date(),
  ): Promise<void> {
    await this.database!.tx(async (tx) => {
      const [answered] = await tx
        .update(privacyRequests)
        .set({
          answer,
          answeredAt: now,
          answeredBy: admin.adminId,
          answeredByEmail: admin.email,
        })
        .where(and(eq(privacyRequests.id, id), isNull(privacyRequests.answeredAt)))
        .returning({ kind: privacyRequests.kind, dueOn: privacyRequests.dueOn });
      if (!answered)
        throw new NotFoundException({
          code: 'PRIVACY_REQUEST_NOT_FOUND',
          message: 'This request was answered already.',
        });
      await logAdmin(tx, admin, {
        action: 'privacy_request.answered',
        entityType: 'privacy_request',
        entityId: id,
        after: answered,
      });
    });
  }
}
