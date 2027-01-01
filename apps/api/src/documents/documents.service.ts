import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  dips,
  documents,
  eq,
  expenses,
  lodgements,
  shiftNozzles,
  shifts,
  sql,
  stockWriteOffs,
  terminalTotals,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  DOCUMENT_ENTITY,
  documentPath,
  effectiveGrant,
  hasRoomFor,
  looksLikeJpeg,
  receiptFits,
  type DocumentType,
} from '@dip-ledger/domain';
import type {
  DocumentInput,
  DocumentList,
  DocumentListQuery,
  DocumentUpload,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { closesForOthers } from '../forecourt/shifts/shift-records.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { StorageService } from '../storage/storage.service.js';

type Input = DocumentInput & { nozzleId: string | null };

/** How long an upload or a view link lasts. */
const LINK_SECONDS = 300;

/**
 * NFR-22, SHF-01, SHF-13 (P1.4): photos of records. A photo is checked against its record, who sends it and
 * the plan's storage before an upload link is given, and kept (a `documents` row) only once the stored file
 * is the size that was checked and a JPEG. A photo never holds up its record: the record is saved first,
 * on its own, and its photo follows.
 */
@Injectable()
export class DocumentsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly storage: StorageService,
    private readonly entitlements: EntitlementService,
    private readonly audit: AuditService,
  ) {}

  /** An upload link for a photo, or `stored` when it is kept already (sent twice). */
  upload(auth: TenantAuth, input: Input): Promise<DocumentUpload> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await this.recordOf(tx, auth, input);
      if (await this.kept(tx, input)) return { status: 'stored' };
      await this.assertRoom(tx, BigInt(input.sizeBytes));
      const path = documentPath(input.docType, input.entityId, input.id);
      const uploadUrl = await this.storage.presignSizedPut(
        auth.tenantId,
        path,
        input.contentType,
        input.sizeBytes,
        LINK_SECONDS,
      );
      return {
        status: 'upload',
        uploadUrl,
        headers: { 'content-type': input.contentType },
      };
    });
  }

  /** Keeps a photo once its file is stored: the size that was checked, and a JPEG. */
  stored(auth: TenantAuth, input: Input): Promise<void> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const record = await this.recordOf(tx, auth, input);
      if (await this.kept(tx, input)) return;
      const path = documentPath(input.docType, input.entityId, input.id);
      const size = await this.storage.size(auth.tenantId, path);
      if (size === null)
        throw new BadRequestException({
          code: 'NOT_UPLOADED',
          message: 'The photo has not arrived yet. Send it again.',
        });
      if (size !== input.sizeBytes)
        throw new BadRequestException({
          code: 'INVALID_RECORD',
          message: 'The photo that arrived is not the one that was checked. Send it again.',
        });
      if (!looksLikeJpeg(await this.storage.firstBytes(auth.tenantId, path, 3)))
        throw new BadRequestException({
          code: 'INVALID_RECORD',
          message: 'Only a JPEG photo can be kept.',
        });
      await this.assertRoom(tx, BigInt(size));
      const inserted = await tx
        .insert(documents)
        .values({
          id: input.id,
          tenantId: auth.tenantId,
          stationId: record.stationId,
          docType: input.docType,
          entityType: DOCUMENT_ENTITY[input.docType],
          entityId: input.entityId,
          nozzleId: input.nozzleId,
          objectPath: path,
          contentType: input.contentType,
          sizeBytes: BigInt(size),
          createdBy: auth.userId,
          deviceId: auth.deviceId,
        })
        .onConflictDoNothing()
        .returning({ id: documents.id });
      if (inserted.length === 0) return;
      await this.audit.record(tx, actorOf(auth), {
        action: 'document.store',
        entityType: DOCUMENT_ENTITY[input.docType],
        entityId: input.entityId,
        stationId: record.stationId,
        before: null,
        after: {
          documentId: input.id,
          docType: input.docType,
          nozzleId: input.nozzleId,
          sizeBytes: String(size),
        },
      });
    });
  }

  /** A record's kept photos with short-lived links, for those who see the station's reports. */
  list(auth: TenantAuth, query: DocumentListQuery): Promise<DocumentList> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const rows = await tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.docType, query.docType),
            eq(documents.entityType, DOCUMENT_ENTITY[query.docType]),
            eq(documents.entityId, query.entityId),
          ),
        )
        .orderBy(asc(documents.storedAt), asc(documents.id));
      const seen = rows.filter(
        (row) =>
          mayLookAt(auth, row.docType, row.stationId) ||
          // INV-07 (P1.6 PR 5b): a write-off's photo, for whoever asks for or approves write-offs there.
          (row.docType === 'write_off_photo' &&
            (effectiveGrant(auth.assignments, 'stock.writeoff.request', row.stationId) ||
              effectiveGrant(auth.assignments, 'stock.adjustment.approve', row.stationId))),
      );
      return {
        documents: await Promise.all(
          seen.map(async (row) => ({
            id: row.id,
            docType: row.docType as DocumentType,
            entityId: row.entityId,
            nozzleId: row.nozzleId,
            sizeBytes: row.sizeBytes.toString(),
            storedAt: row.storedAt.toISOString(),
            url: await this.storage.presignGet(auth.tenantId, row.objectPath, LINK_SECONDS),
          })),
        ),
      };
    });
  }

  /**
   * The record a photo belongs to, and whether the caller may add its photo: SHF-01, whoever may open that
   * shift (an attendant their own); SHF-13, whoever enters the station's terminal totals (a manager);
   * WET-01, whoever records dips at the dip's station; RPT-09, whoever records lodgements; INV-07, whoever asks for write-offs there; EXP1-01, whoever may request expenses there (with
   * own scope, only the one who made it), and EXP1-06, a receipt under RECEIPT_MAX_BYTES. TODO(PRD-GAP): "whoever may make the record may add
   * its photo" is the CTO's default (28 Dec).
   * Another business's record, or one not yet arrived, is not found.
   */
  private async recordOf(
    tx: TenantTx,
    auth: TenantAuth,
    input: Input,
  ): Promise<{ stationId: string }> {
    const notFound = new NotFoundException({
      code: 'NOT_FOUND',
      message: 'The record of this photo has not arrived yet.',
    });
    const denied = new ForbiddenException({
      code: 'PERMISSION_DENIED',
      message: 'You cannot add a photo to this record.',
    });
    if (input.docType === 'meter_photo') {
      const [row] = await tx
        .select({
          stationId: shifts.stationId,
          attendantId: shifts.attendantId,
          openedBy: shifts.createdBy,
        })
        .from(shiftNozzles)
        .innerJoin(shifts, eq(shifts.id, shiftNozzles.shiftId))
        .where(
          and(eq(shiftNozzles.shiftId, input.entityId), eq(shiftNozzles.nozzleId, input.nozzleId!)),
        );
      if (!row) throw notFound;
      const grant = effectiveGrant(auth.assignments, 'shift.open', row.stationId);
      if (!grant) throw notFound;
      if (grant.scope === 'own' && row.attendantId !== auth.userId && row.openedBy !== auth.userId)
        throw denied;
      return { stationId: row.stationId };
    }
    if (input.docType === 'dip_photo') {
      const [dip] = await tx
        .select({ stationId: dips.stationId })
        .from(dips)
        .where(eq(dips.id, input.entityId));
      if (!dip || !effectiveGrant(auth.assignments, 'tank.dip.record', dip.stationId))
        throw notFound;
      return { stationId: dip.stationId };
    }
    if (input.docType === 'expense_receipt') {
      if (!receiptFits(input.sizeBytes))
        throw new BadRequestException({
          code: 'INVALID_RECORD',
          message: 'A receipt photo must be under 300 KB. Take it again.',
        });
      const [expense] = await tx
        .select({ stationId: expenses.stationId, createdBy: expenses.createdBy })
        .from(expenses)
        .where(eq(expenses.id, input.entityId));
      const grant =
        expense && effectiveGrant(auth.assignments, 'expense.request', expense.stationId);
      if (!expense || !grant) throw notFound;
      if (grant.scope === 'own' && expense.createdBy !== auth.userId) throw denied;
      return { stationId: expense.stationId };
    }
    if (input.docType === 'write_off_photo') {
      // INV-07 (P1.6 PR 5b): whoever may ask for write-offs at its station; with own scope, who asked.
      const [writeOff] = await tx
        .select({ stationId: stockWriteOffs.stationId, requestedBy: stockWriteOffs.requestedBy })
        .from(stockWriteOffs)
        .where(eq(stockWriteOffs.id, input.entityId));
      const grant =
        writeOff && effectiveGrant(auth.assignments, 'stock.writeoff.request', writeOff.stationId);
      if (!writeOff || !grant) throw notFound;
      if (grant.scope === 'own' && writeOff.requestedBy !== auth.userId) throw denied;
      return { stationId: writeOff.stationId };
    }
    if (input.docType === 'lodgement_slip') {
      // RPT-09 (P1.7): whoever records lodgements.
      const [lodgement] = await tx
        .select({ stationId: lodgements.stationId })
        .from(lodgements)
        .where(eq(lodgements.id, input.entityId));
      if (
        !lodgement ||
        !effectiveGrant(auth.assignments, 'reports.company.view', lodgement.stationId)
      )
        throw notFound;
      return { stationId: lodgement.stationId };
    }
    const [row] = await tx
      .select({ stationId: terminalTotals.stationId })
      .from(terminalTotals)
      .where(eq(terminalTotals.id, input.entityId));
    if (!row || !effectiveGrant(auth.assignments, 'shift.close', row.stationId)) throw notFound;
    if (!closesForOthers({ assignments: auth.assignments, stationId: row.stationId })) throw denied;
    return { stationId: row.stationId };
  }

  /** Whether this photo is kept already; the same id for another record is refused. */
  private async kept(tx: TenantTx, input: Input): Promise<boolean> {
    const [row] = await tx
      .select({ docType: documents.docType, entityId: documents.entityId })
      .from(documents)
      .where(eq(documents.id, input.id));
    if (!row) return false;
    if (row.docType !== input.docType || row.entityId !== input.entityId)
      throw new ConflictException({
        code: 'INVALID_RECORD',
        message: 'This photo belongs to another record.',
      });
    return true;
  }

  /** BR-SUB-04, NFR-22: the plan's storage (storage_gb, per tenant) holds one more file of this size. */
  private async assertRoom(tx: TenantTx, adding: bigint): Promise<void> {
    const { entitlements } = await this.entitlements.load(tx);
    const [used] = await tx
      .select({ bytes: sql<string>`coalesce(sum(${documents.sizeBytes}), 0)` })
      .from(documents);
    if (hasRoomFor(BigInt(used?.bytes ?? '0'), adding, entitlements.limits.storage_gb)) return;
    throw new ForbiddenException({
      code: 'PLAN_LIMIT_REACHED',
      message:
        'Your plan’s storage is full, so this photo was not kept. The record itself is saved.',
    });
  }
}

/** Photos that show money. A storekeeper sees the stock side of the reports alone (reports.station.view, stock only). */
const MONEY_PHOTOS = ['terminal_summary', 'expense_receipt', 'lodgement_slip'];

function mayLookAt(auth: TenantAuth, docType: string, stationId: string): boolean {
  const grant = effectiveGrant(auth.assignments, 'reports.station.view', stationId);
  return grant !== null && !(grant.qualifier === 'stock_only' && MONEY_PHOTOS.includes(docType));
}
