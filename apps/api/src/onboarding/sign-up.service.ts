import { createHmac, randomInt, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { hashPassword } from 'better-auth/crypto';
import {
  accounts,
  and,
  count,
  desc,
  eq,
  gt,
  isNull,
  lt,
  memberships,
  planVersions,
  plans,
  roleAssignments,
  signupCodes,
  signups,
  sql,
  subscriptions,
  tenants,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import type {
  SignUpDone,
  SignUpInput,
  SignUpStarted,
  SignUpVerifyInput,
} from '@dip-ledger/contracts';
import {
  EMAIL_CODE_LENGTH,
  EMAIL_CODE_TTL_SECONDS,
  MAX_SIGN_UP_CODES_PER_HOUR,
  MAX_SIGN_UP_CODE_TRIES,
  SIGN_UP_RESEND_SECONDS,
  TRIAL_PLAN_KEY,
} from '@dip-ledger/domain';
import { trialDays } from '../billing/platform-settings.js';
import { AuditService } from '../audit/audit.service.js';
import { sameDigest } from '../auth/tokens.js';
import {
  assertWording,
  fillNumbers,
  readNumbers,
  recordMarketing,
} from '../contact/contact-numbers.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { MailService } from '../mail/mail.service.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * ONB-01, ONB-02, BR-SUB-01: a new business signs itself up. Nothing but the waiting sign-up exists until
 * the emailed code proves the address; then the business, its owner and its trial are made in one
 * transaction. Until the code is right, no answer or email tells whether the address has an account.
 */
@Injectable()
export class SignUpService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  async start(input: SignUpInput): Promise<SignUpStarted> {
    const numbers = readNumbers(input, { phoneNeeded: true });
    if (input.marketing) assertWording(input.marketing);
    const signUpId = randomUUID();
    const code = newCode();
    const passwordHash = await hashPassword(input.password);
    await this.db.withUser(null, async (tx) => {
      await this.countCode(tx, input.email);
      // Nothing of an unfinished sign-up is needed after a day.
      const old = new Date(Date.now() - DAY_MS);
      await tx.delete(signups).where(lt(signups.createdAt, old));
      await tx.delete(signupCodes).where(lt(signupCodes.sentAt, old));
      await tx.insert(signups).values({
        id: signUpId,
        email: input.email,
        name: input.name,
        phone: numbers.phone!,
        whatsapp: numbers.whatsapp,
        marketingAgreed: input.marketing?.agreed ?? false,
        marketingWording: input.marketing?.wording ?? null,
        passwordHash,
        businessName: input.businessName,
        stationCount: input.stationCount,
        codeHash: hashCode(signUpId, code),
        codeExpiresAt: codeExpiry(),
      });
    });
    await this.sendCode(input.email, code);
    return { signUpId, resendAt: resendAt() };
  }

  async resend(signUpId: string): Promise<SignUpStarted> {
    const code = newCode();
    const email = await this.db.withUser(null, async (tx) => {
      const [waiting] = await tx
        .select({ email: signups.email })
        .from(signups)
        .where(and(eq(signups.id, signUpId), isNull(signups.completedAt)));
      if (!waiting) throw new NotFoundException('Start the sign-up again');
      await this.countCode(tx, waiting.email);
      await tx
        .update(signups)
        .set({ codeHash: hashCode(signUpId, code), codeExpiresAt: codeExpiry(), tries: 0 })
        .where(eq(signups.id, signUpId));
      return waiting.email;
    });
    await this.sendCode(email, code);
    return { signUpId, resendAt: resendAt() };
  }

  async verify({ signUpId, code }: SignUpVerifyInput): Promise<SignUpDone> {
    // The try is counted in its own transaction, in one statement, so a refusal below cannot undo it and
    // tries sent together cannot pass the limit.
    const tried = await this.db.withUser(null, (tx) =>
      tx
        .update(signups)
        .set({ tries: sql`${signups.tries} + 1` })
        .where(
          and(
            eq(signups.id, signUpId),
            isNull(signups.completedAt),
            lt(signups.tries, MAX_SIGN_UP_CODE_TRIES),
            gt(signups.codeExpiresAt, new Date()),
          ),
        )
        .returning({ codeHash: signups.codeHash }),
    );
    const waiting = tried[0];
    if (!waiting)
      throw new BadRequestException({
        code: 'CODE_SPENT',
        message: 'This code can no longer be used. Ask for a new one.',
      });
    const codeHash = hashCode(signUpId, code);
    if (!sameDigest(waiting.codeHash, codeHash))
      throw new BadRequestException({
        code: 'CODE_WRONG',
        message: 'That code is not right. Use the one in the newest email.',
      });

    const tenantId = randomUUID();
    return this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      // Taken once: a second request with the same code finds nothing to complete.
      const [signUp] = await tx
        .select()
        .from(signups)
        .where(
          and(
            eq(signups.id, signUpId),
            isNull(signups.completedAt),
            eq(signups.codeHash, codeHash),
          ),
        )
        .for('update');
      if (!signUp?.passwordHash)
        throw new BadRequestException({
          code: 'CODE_SPENT',
          message: 'This code can no longer be used. Ask for a new one.',
        });
      await tx
        .update(signups)
        .set({ completedAt: new Date(), passwordHash: null })
        .where(eq(signups.id, signUpId));
      return this.createBusiness(tx, tenantId, { ...signUp, passwordHash: signUp.passwordHash });
    });
  }

  private async createBusiness(
    tx: TenantTx,
    tenantId: string,
    signUp: typeof signups.$inferSelect & { passwordHash: string },
  ): Promise<SignUpDone> {
    // The fuel products and the expense categories come with the row, from the tenants triggers.
    await tx.insert(tenants).values({
      id: tenantId,
      name: signUp.businessName,
      plannedStations: signUp.stationCount,
    });
    const { userId, existingAccount } = await this.owner(tx, signUp);
    // NFR-08: kept only now, when the code has proved whose answer it is.
    if (signUp.marketingWording)
      await recordMarketing(tx, userId, {
        agreed: signUp.marketingAgreed,
        wording: signUp.marketingWording,
      });
    const [membership] = await tx
      .insert(memberships)
      .values({ tenantId, userId, staffNumber: '0001' })
      .returning({ id: memberships.id });
    if (!membership) throw new Error('Membership insert returned nothing');
    await tx
      .insert(roleAssignments)
      .values({ tenantId, membershipId: membership.id, role: 'owner', stationId: null });

    // BR-SUB-01, BR-SUB-06: the newest version of Growth.
    const [growth] = await tx
      .select({ id: planVersions.id })
      .from(planVersions)
      .innerJoin(plans, eq(plans.id, planVersions.planId))
      .where(eq(plans.key, TRIAL_PLAN_KEY))
      .orderBy(desc(planVersions.version))
      .limit(1);
    if (!growth) throw new Error('The trial plan is missing');
    const trialEndsAt = new Date(Date.now() + (await trialDays(tx)) * DAY_MS);
    await tx
      .insert(subscriptions)
      .values({ tenantId, planVersionId: growth.id, status: 'trialing', trialEndsAt });
    await this.audit.record(
      tx,
      { tenantId, userId, deviceId: null },
      {
        action: 'tenant.sign_up',
        entityType: 'tenant',
        entityId: tenantId,
        after: {
          name: signUp.businessName,
          plannedStations: signUp.stationCount,
          trialEndsAt: trialEndsAt.toISOString(),
        },
      },
    );
    return { tenantId, existingAccount };
  }

  /** PLT-08: one login per person. Someone who already has one keeps it, password included. */
  private async owner(
    tx: TenantTx,
    signUp: typeof signups.$inferSelect & { passwordHash: string },
  ): Promise<{ userId: string; existingAccount: boolean }> {
    const [made] = await tx
      .insert(users)
      .values({
        name: signUp.name,
        email: signUp.email,
        emailVerified: true,
        phone: signUp.phone,
        whatsapp: signUp.whatsapp,
      })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (made) {
      await tx.insert(accounts).values({
        accountId: made.id,
        providerId: 'credential',
        userId: made.id,
        password: signUp.passwordHash,
      });
      return { userId: made.id, existingAccount: false };
    }
    const [existing] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, signUp.email));
    if (!existing) throw new Error('The account was not found');
    await fillNumbers(tx, existing.id, signUp);
    return { userId: existing.id, existingAccount: true };
  }

  /** What the sign-up page promises. */
  terms(): Promise<{ trialDays: number }> {
    return this.db.withUser(null, async (tx) => ({ trialDays: await trialDays(tx) }));
  }

  /** ONB-01: a minute between two codes and a few an hour to one address, over all its sign-ups. */
  private async countCode(tx: TenantTx, email: string): Promise<void> {
    // Two requests together for one address take turns.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`sign-up:${email}`}))`);
    const now = Date.now();
    const sent = async (since: number) => {
      const [row] = await tx
        .select({ n: count() })
        .from(signupCodes)
        .where(and(eq(signupCodes.email, email), gt(signupCodes.sentAt, new Date(since))));
      return row?.n ?? 0;
    };
    if (
      (await sent(now - SIGN_UP_RESEND_SECONDS * 1000)) > 0 ||
      (await sent(now - HOUR_MS)) >= MAX_SIGN_UP_CODES_PER_HOUR
    )
      throw new HttpException(
        {
          code: 'TOO_MANY_CODES',
          message:
            'We have just sent a code to this address. Wait a minute and check your email; after several codes, wait an hour.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    await tx.insert(signupCodes).values({ email });
  }

  private sendCode(email: string, code: string): Promise<void> {
    // Nothing typed in the form goes into the email: it may be sent to somebody else's address.
    return this.mail.send({
      to: email,
      subject: 'Your Dip Ledger sign-up code',
      text:
        `Your code is ${code}. It expires in ${EMAIL_CODE_TTL_SECONDS / 60} minutes.\n\n` +
        `Enter it on the sign-up page to start your free trial. If you didn't ask for it, ignore this email.`,
    });
  }
}

function newCode(): string {
  return String(randomInt(10 ** EMAIL_CODE_LENGTH)).padStart(EMAIL_CODE_LENGTH, '0');
}

/** Keyed, and tied to the sign-up: six digits under a plain hash could be read back from a copy of the table. */
function hashCode(signUpId: string, code: string): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('BETTER_AUTH_SECRET is not set.');
  return createHmac('sha256', secret).update(`sign-up:${signUpId}:${code}`).digest('hex');
}

const codeExpiry = () => new Date(Date.now() + EMAIL_CODE_TTL_SECONDS * 1000);
const resendAt = () => new Date(Date.now() + SIGN_UP_RESEND_SECONDS * 1000).toISOString();
