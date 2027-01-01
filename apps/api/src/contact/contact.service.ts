import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  desc,
  eq,
  marketingAnswers,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { CONTACT_ROLES, readPhone } from '@dip-ledger/domain';
import type { ContactNumbersInput, OwnNumbers, OwnNumbersInput } from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { RequestAuth, TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import {
  activeAssignments,
  actorOf,
  assertMayManage,
  tenantContext,
} from '../staff/staff-access.js';
import { assertWording, readNumbers, recordMarketing } from './contact-numbers.js';

/** An owner or a station manager where they work now: the people Dip Ledger calls. */
const isContact = (roles: readonly { role: string }[]) =>
  roles.some(({ role }) => (CONTACT_ROLES as readonly string[]).includes(role));

/** ONB-01, ONB-03: a person's numbers for calls and WhatsApp, and whether they want offers (NFR-08). */
@Injectable()
export class ContactService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  own(auth: RequestAuth): Promise<OwnNumbers> {
    const userId = this.person(auth);
    return this.db.withUser(userId, (tx) => this.read(tx, auth));
  }

  async saveOwn(auth: RequestAuth, input: OwnNumbersInput): Promise<OwnNumbers> {
    const userId = this.person(auth);
    const numbers = readNumbers(input, { phoneNeeded: isContact(auth.assignments) });
    if (input.marketing) assertWording(input.marketing);
    return this.db.withUser(userId, async (tx) => {
      await tx
        .update(users)
        .set({ ...numbers, numbersAskClosedAt: new Date() })
        .where(eq(users.id, userId));
      if (input.marketing) await recordMarketing(tx, userId, input.marketing);
      return this.read(tx, auth);
    });
  }

  /** ONB-03: the line on Home is put away. What it asked for stays as it is. */
  async closeAsk(auth: RequestAuth): Promise<void> {
    const userId = this.person(auth);
    await this.db.withUser(userId, (tx) =>
      tx.update(users).set({ numbersAskClosedAt: new Date() }).where(eq(users.id, userId)),
    );
  }

  /** ONB-03: an owner corrects a station manager's numbers. The audit log says that, and not the numbers. */
  async saveManagers(
    auth: TenantAuth,
    membershipId: string,
    input: ContactNumbersInput,
  ): Promise<void> {
    const numbers = readNumbers(input, { phoneNeeded: true });
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const target = await assertMayManage(tx, auth, 'company.settings.manage', membershipId);
      if (target.deactivatedAt) throw new ConflictException('This person is deactivated');
      const roles = await activeAssignments(tx, membershipId);
      // An owner's numbers are their own to change, also for another owner.
      if (!roles.some((r) => r.role === 'station_manager') || roles.some((r) => r.role === 'owner'))
        throw new ForbiddenException({
          code: 'NOT_A_MANAGER',
          message: 'You can correct the numbers of your station managers only',
        });
      const [before] = await tx
        .select({ phone: users.phone, whatsapp: users.whatsapp })
        .from(users)
        .where(eq(users.id, target.userId));
      await tx.update(users).set(numbers).where(eq(users.id, target.userId));
      await this.audit.record(tx, actorOf(auth), {
        action: 'staff.numbers',
        entityType: 'membership',
        entityId: membershipId,
        after: {
          phone: before?.phone === numbers.phone ? 'kept' : 'changed',
          whatsapp: before?.whatsapp === numbers.whatsapp ? 'kept' : 'changed',
        },
      });
    });
  }

  /** Numbers never go to a station phone, and support looks them up in the console. */
  private person(auth: RequestAuth): string {
    if (auth.deviceId || auth.support)
      throw new ForbiddenException({
        code: 'WEB_ONLY',
        message: 'Sign in on the web with your own account to see your numbers',
      });
    return auth.userId;
  }

  private async read(tx: TenantTx, auth: RequestAuth): Promise<OwnNumbers> {
    const [user] = await tx
      .select({ phone: users.phone, whatsapp: users.whatsapp, closedAt: users.numbersAskClosedAt })
      .from(users)
      .where(eq(users.id, auth.userId));
    if (!user) throw new NotFoundException();
    const [answer] = await tx
      .select({ agreed: marketingAnswers.agreed, answeredAt: marketingAnswers.answeredAt })
      .from(marketingAnswers)
      .where(eq(marketingAnswers.userId, auth.userId))
      .orderBy(desc(marketingAnswers.seq))
      .limit(1);
    const missing =
      !user.phone || !readPhone(user.phone)
        ? 'phone'
        : !user.whatsapp
          ? 'whatsapp'
          : answer
            ? null
            : 'offers';
    return {
      phone: user.phone,
      whatsapp: user.whatsapp,
      marketing: answer
        ? { agreed: answer.agreed, answeredAt: answer.answeredAt.toISOString() }
        : null,
      ask: isContact(auth.assignments) && !user.closedAt ? missing : null,
    };
  }
}
