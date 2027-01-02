import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  businessExports,
  desc,
  eq,
  sql,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import type {
  BusinessExport,
  BusinessExportAsked,
  BusinessExportFile,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { isDeliverable } from '../mail/mail.service.js';
import { isSample } from '../onboarding/sample/is-sample.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { StorageService } from '../storage/storage.service.js';
import { BusinessExportQueue } from './business-export-queue.js';

/** How long the address of the file itself works: the page gives a new one each time. */
const FILE_LINK_SECONDS = 5 * 60;
const SHOWN = 5;

/** Where the file is kept, under its tenant. */
export const businessExportPath = (id: string) => `business-exports/${id}.zip`;

type Row = typeof businessExports.$inferSelect;
const isOver = (row: Row, now: Date) =>
  row.status === 'expired' || (row.status === 'ready' && row.expiresAt! <= now);

/**
 * NFR-08 (ADR 0029): an owner takes the whole business out as one ZIP, also while the account is read-only. The worker
 * makes it. Asking and fetching are both in the audit log.
 */
@Injectable()
export class BusinessExportService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly queue: BusinessExportQueue,
    private readonly storage: StorageService,
  ) {}

  list(auth: TenantAuth, now = new Date()): Promise<BusinessExport[]> {
    assertOwnerOnTheWeb(auth);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const rows = await tx
        .select({ row: businessExports, name: users.name })
        .from(businessExports)
        .innerJoin(users, eq(users.id, businessExports.requestedBy))
        .orderBy(desc(businessExports.requestedAt))
        .limit(SHOWN);
      return rows.map(({ row, name }) => ({
        id: row.id,
        requestedBy: name,
        requestedAt: row.requestedAt.toISOString(),
        status: isOver(row, now) ? 'expired' : (row.status as BusinessExport['status']),
        expiresAt: row.expiresAt?.toISOString() ?? null,
      }));
    });
  }

  async request(auth: TenantAuth): Promise<BusinessExportAsked> {
    assertOwnerOnTheWeb(auth);
    const asked = await this.db.withTenant(tenantContext(auth), async (tx) => {
      // The button pressed twice, or by two owners, is one file.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`business_export:${auth.tenantId}`}))`,
      );
      const [waiting] = await tx
        .select({ id: businessExports.id, by: businessExports.requestedBy })
        .from(businessExports)
        .where(eq(businessExports.status, 'pending'));
      if (waiting)
        return { id: waiting.id, emailed: waiting.by === auth.userId && (await emailed(tx, auth)) };
      const [made] = await tx
        .insert(businessExports)
        .values({ tenantId: auth.tenantId, requestedBy: auth.userId })
        .returning({ id: businessExports.id });
      await this.audit.record(tx, actorOf(auth), {
        action: 'business.export',
        entityType: 'business_export',
        entityId: made!.id,
      });
      return { id: made!.id, emailed: await emailed(tx, auth) };
    });
    if (!(await this.queue.make({ tenantId: auth.tenantId, exportId: asked.id })))
      throw new ServiceUnavailableException({
        code: 'EXPORT_NOT_STARTED',
        message: 'The file could not be started. Try again in a few minutes.',
      });
    return asked;
  }

  async file(auth: TenantAuth, id: string, now = new Date()): Promise<BusinessExportFile> {
    assertOwnerOnTheWeb(auth);
    const filename = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [row] = await tx.select().from(businessExports).where(eq(businessExports.id, id));
      if (!row)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'This file was not found.' });
      if (isOver(row, now))
        throw new GoneException({
          code: 'EXPORT_EXPIRED',
          message: 'This file was deleted after 7 days. Ask for a new one.',
        });
      if (row.status !== 'ready')
        throw new ConflictException({
          code: 'EXPORT_NOT_READY',
          message: 'This file is not ready yet.',
        });
      await this.audit.record(tx, actorOf(auth), {
        action: 'business.export.download',
        entityType: 'business_export',
        entityId: id,
      });
      return row.filename!;
    });
    return {
      url: await this.storage.presignGet(
        auth.tenantId,
        businessExportPath(id),
        FILE_LINK_SECONDS,
        filename,
      ),
    };
  }
}

/** Nobody takes a whole business out through a station's phone, and support never does. */
function assertOwnerOnTheWeb(auth: TenantAuth): void {
  if (auth.support || auth.deviceId || !auth.assignments.some(({ role }) => role === 'owner'))
    throw new ForbiddenException({
      code: 'OWNER_ONLY',
      message: 'Only an owner can take out all records, signed in on the web.',
    });
}

async function emailed(tx: TenantTx, auth: TenantAuth): Promise<boolean> {
  const [person] = await tx
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, auth.userId));
  return !!person && isDeliverable(person.email) && !(await isSample(tx));
}
