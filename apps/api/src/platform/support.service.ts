import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  desc,
  eq,
  isNull,
  sql,
  supportGrants,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import type { SupportGrantInput, SupportOverview } from '@dip-ledger/contracts';
import { SUPPORT_USER_ID, supportAccess } from '@dip-ledger/domain';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { logAdmin, type PlatformAdmin } from './admin-log.js';
import { openGrants } from './support-access.js';

const HOUR = 3_600_000;

/** ADM-06: the owner opens the back office to support and closes it; an admin goes in. */
@Injectable()
export class SupportService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  overview(auth: TenantAuth, now = new Date()): Promise<SupportOverview> {
    return this.db.withTenant(auth, async (tx) => {
      const grants = await tx
        .select()
        .from(supportGrants)
        .orderBy(desc(supportGrants.grantedAt))
        .limit(20);
      const open = supportAccess(grants, now);
      return {
        read: open.read?.toISOString() ?? null,
        write: open.write?.toISOString() ?? null,
        grants: grants.map((grant) => ({
          id: grant.id,
          access: grant.access,
          grantedAt: grant.grantedAt.toISOString(),
          expiresAt: grant.expiresAt.toISOString(),
          endedAt: grant.endedAt?.toISOString() ?? null,
        })),
      };
    });
  }

  async grant(
    auth: TenantAuth,
    { access, hours }: SupportGrantInput,
    now = new Date(),
  ): Promise<void> {
    await this.inTurn(auth, async (tx) => {
      const grants = await openGrants(tx, now);
      if (grants.some((grant) => grant.access === access))
        throw new ConflictException({
          code: 'SUPPORT_ALREADY_OPEN',
          message: 'This is open already. End it first to choose another time.',
        });
      if (access === 'write' && !supportAccess(grants, now).read)
        throw new ConflictException({
          code: 'SUPPORT_NOT_OPEN',
          message: 'Let support look first. Changing things is a second step.',
        });
      const expiresAt = new Date(now.getTime() + hours * HOUR);
      const [made] = await tx
        .insert(supportGrants)
        .values({
          tenantId: auth.tenantId,
          access,
          grantedBy: auth.userId,
          grantedAt: now,
          expiresAt,
        })
        .returning({ id: supportGrants.id });
      await this.audit.record(tx, auth, {
        action: 'support.granted',
        entityType: 'support_grant',
        entityId: made!.id,
        after: { access, hours, expiresAt },
      });
    });
  }

  /** Ending the right to look ends the right to change too. */
  async end(auth: TenantAuth, id: string, now = new Date()): Promise<void> {
    await this.inTurn(auth, async (tx) => {
      const open = await openGrants(tx, now);
      const chosen = open.find((grant) => grant.id === id);
      if (!chosen) throw new NotFoundException('This support access is not open.');
      for (const grant of open.filter((one) => one === chosen || chosen.access === 'read')) {
        await tx
          .update(supportGrants)
          .set({ endedAt: now, endedBy: auth.userId })
          .where(and(eq(supportGrants.id, grant.id), isNull(supportGrants.endedAt)));
        await this.audit.record(tx, auth, {
          action: 'support.ended',
          entityType: 'support_grant',
          entityId: grant.id,
          before: { access: grant.access, expiresAt: grant.expiresAt },
        });
      }
    });
  }

  /** An admin opens the back office from the console. Each later request is checked by SupportAccess. */
  async open(admin: PlatformAdmin, tenantId: string, now = new Date()): Promise<void> {
    await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      if (!supportAccess(await openGrants(tx, now), now).read)
        throw new ConflictException({
          code: 'SUPPORT_NOT_OPEN',
          message: 'The owner has not opened support access. They do it under Settings.',
        });
      await this.audit.record(
        tx,
        { tenantId, userId: SUPPORT_USER_ID, deviceId: null },
        { action: 'support.entered', entityType: 'support', after: { platformAdmin: admin.email } },
      );
      await logAdmin(tx, admin, {
        action: 'tenant.support_entered',
        tenantId,
        entityType: 'support',
      });
    });
  }

  async pageViewed(auth: TenantAuth, page: string): Promise<void> {
    await this.db.withTenant(auth, (tx) =>
      this.audit.record(tx, auth, {
        action: 'support.page',
        entityType: 'support',
        after: { platformAdmin: auth.support?.email, page },
      }),
    );
  }

  /** Two tabs of the owner take turns, so that one access is never open twice. */
  private inTurn(auth: TenantAuth, fn: (tx: TenantTx) => Promise<void>): Promise<void> {
    return this.db.withTenant(auth, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`support:${auth.tenantId}`}))`);
      await fn(tx);
    });
  }
}
