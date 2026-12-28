import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  isNull,
  sql,
  suppliers,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant } from '@dip-ledger/domain';
import type { SupplierInput, SupplierRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import type { TenantAuth } from '../common/http.js';
import { AuditService } from '../audit/audit.service.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { refuse } from '../setup/setup-access.js';

type Supplier = typeof suppliers.$inferSelect;

/** INV-11: bank details, terms and balances are for holders of supplier.manage (company-wide). */
export function maySeeSupplierMoney(auth: TenantAuth): boolean {
  return effectiveGrant(auth.assignments, 'supplier.manage', null) !== null;
}

export function supplierRow(supplier: Supplier, withMoney: boolean): SupplierRow {
  return {
    id: supplier.id,
    name: supplier.name,
    contactName: supplier.contactName,
    phone: supplier.phone,
    email: supplier.email,
    address: supplier.address,
    paymentTermsDays: withMoney ? supplier.paymentTermsDays : null,
    bankName: withMoney ? supplier.bankName : null,
    bankAccountNumber: withMoney ? supplier.bankAccountNumber : null,
    bankAccountName: withMoney ? supplier.bankAccountName : null,
    archivedAt: supplier.archivedAt?.toISOString() ?? null,
  };
}

/** What the audit keeps of a supplier: every field, so a bank change shows its old and new values. */
function audited(supplier: Supplier) {
  return {
    name: supplier.name,
    contactName: supplier.contactName,
    phone: supplier.phone,
    email: supplier.email,
    address: supplier.address,
    paymentTermsDays: supplier.paymentTermsDays,
    bankName: supplier.bankName,
    bankAccountNumber: supplier.bankAccountNumber,
    bankAccountName: supplier.bankAccountName,
    archivedAt: supplier.archivedAt?.toISOString() ?? null,
  };
}

const BANK_FIELDS = ['bankName', 'bankAccountNumber', 'bankAccountName'] as const;

/** INV-11: the business's suppliers, shared by every station. */
@Injectable()
export class SuppliersService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  /** Whoever may order sees the suppliers; their bank details and terms only with supplier.manage. */
  list(auth: TenantAuth, includeArchived: boolean): Promise<SupplierRow[]> {
    const withMoney = maySeeSupplierMoney(auth);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const rows = await tx
        .select()
        .from(suppliers)
        .where(includeArchived ? undefined : isNull(suppliers.archivedAt))
        .orderBy(asc(sql`lower(${suppliers.name})`));
      return rows.map((row) => supplierRow(row, withMoney));
    });
  }

  create(auth: TenantAuth, input: SupplierInput): Promise<SupplierRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await this.assertNameFree(tx, input.name, null);
      const [created] = await tx
        .insert(suppliers)
        .values({ ...input, tenantId: auth.tenantId, createdBy: auth.userId })
        .returning();
      await this.audit.record(tx, actorOf(auth), {
        action: 'supplier.create',
        entityType: 'supplier',
        entityId: created!.id,
        after: audited(created!),
      });
      return supplierRow(created!, true);
    });
  }

  update(auth: TenantAuth, id: string, input: SupplierInput): Promise<SupplierRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const before = await this.load(tx, id);
      await this.assertNameFree(tx, input.name, id);
      const [after] = await tx
        .update(suppliers)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(suppliers.id, id))
        .returning();
      const bankChanged = BANK_FIELDS.some((field) => before[field] !== after![field]);
      await this.audit.record(tx, actorOf(auth), {
        action: bankChanged ? 'supplier.bank_details.change' : 'supplier.update',
        entityType: 'supplier',
        entityId: id,
        before: audited(before),
        after: audited(after!),
      });
      return supplierRow(after!, true);
    });
  }

  /** Archived, never removed: its orders, receipts and invoices keep it. */
  setArchived(auth: TenantAuth, id: string, archived: boolean): Promise<SupplierRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const before = await this.load(tx, id);
      if (!archived) await this.assertNameFree(tx, before.name, id);
      const [after] = await tx
        .update(suppliers)
        .set({
          archivedAt: archived ? (before.archivedAt ?? new Date()) : null,
          updatedAt: new Date(),
        })
        .where(eq(suppliers.id, id))
        .returning();
      await this.audit.record(tx, actorOf(auth), {
        action: archived ? 'supplier.archive' : 'supplier.restore',
        entityType: 'supplier',
        entityId: id,
        before: audited(before),
        after: audited(after!),
      });
      return supplierRow(after!, true);
    });
  }

  private async load(tx: TenantTx, id: string): Promise<Supplier> {
    const [row] = await tx.select().from(suppliers).where(eq(suppliers.id, id));
    if (!row) throw new NotFoundException('No such supplier');
    return row;
  }

  private async assertNameFree(tx: TenantTx, name: string, id: string | null): Promise<void> {
    const [same] = await tx
      .select({ id: suppliers.id })
      .from(suppliers)
      .where(and(sql`lower(${suppliers.name}) = lower(${name})`, isNull(suppliers.archivedAt)));
    if (same && same.id !== id) refuse('SUPPLIER_NAME_TAKEN', 'A supplier already has this name');
  }
}
