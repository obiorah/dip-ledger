import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  desc,
  documents,
  eq,
  expenseCategories,
  expenseDecisions,
  expenses,
  expenseSettings,
  gte,
  inArray,
  isNull,
  lte,
  stations,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveGrant,
  mayNotApprove,
  mayNotReverse,
  selfReversed,
  settingInForce,
  someoneElseMayDecide,
  stationsWithPermission,
} from '@dip-ledger/domain';
import type {
  expenseCategoryChange,
  expenseCategoryInput,
  expenseSettingInput,
  expensesQuery,
  ExpenseApproverOption,
  ExpenseCategory,
  ExpenseSettingSummary,
  ExpensesPage,
  ExpenseSummary,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { actorOf, assertStationExists, tenantContext } from '../staff/staff-access.js';
import { figuresOf, statusesOf } from './expense-totals.js';

type Query = (typeof expensesQuery)['_output'];
type CategoryInput = (typeof expenseCategoryInput)['_output'];
type CategoryChange = (typeof expenseCategoryChange)['_output'];
type SettingInput = (typeof expenseSettingInput)['_output'];

/** The longest period the page adds up at once. */
const MAX_DAYS = 366;
const DAY_MS = 86_400_000;

/**
 * EXP1-01, EXP1-02, EXP1-05 (P1.6): the back office's Expenses page. Whoever may request expenses sees those
 * of their stations (an attendant, cashier or storekeeper only their own), with the totals by category,
 * station and day. The owner keeps the categories and each station's limit and named approver.
 */
@Injectable()
export class ExpensesOfficeService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async page(auth: TenantAuth, query: Query): Promise<ExpensesPage> {
    const days = (Date.parse(query.to) - Date.parse(query.from)) / DAY_MS;
    if (days < 0) throw new BadRequestException('The period ends before it starts.');
    if (days >= MAX_DAYS) throw new BadRequestException('Choose a period of a year or less.');
    const where = stationsWithPermission(auth.assignments, 'expense.request');
    if (query.stationId && where !== 'all' && !where.includes(query.stationId))
      throw new NotFoundException('No such station');
    const stationIds = query.stationId ? [query.stationId] : where;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      // RLS hides another business's station, so this is also the cross-tenant check.
      if (query.stationId) await assertStationExists(tx, query.stationId);
      if (stationIds !== 'all' && stationIds.length === 0)
        return { expenses: [], byCategory: [], byStation: [], byDay: [] };
      const found = await tx
        .select({
          id: expenses.id,
          stationId: expenses.stationId,
          stationName: stations.name,
          categoryId: expenses.categoryId,
          categoryName: expenseCategories.name,
          amountKobo: expenses.amountKobo,
          payee: expenses.payee,
          source: expenses.source,
          shiftId: expenses.shiftId,
          tillSessionId: expenses.tillSessionId,
          spentOn: expenses.spentOn,
          tradingDay: expenses.tradingDay,
          note: expenses.note,
          madeAt: expenses.madeAt,
          createdBy: expenses.createdBy,
        })
        .from(expenses)
        .innerJoin(stations, eq(stations.id, expenses.stationId))
        .innerJoin(expenseCategories, eq(expenseCategories.id, expenses.categoryId))
        .where(
          and(
            gte(expenses.tradingDay, query.from),
            lte(expenses.tradingDay, query.to),
            stationIds === 'all' ? undefined : inArray(expenses.stationId, stationIds),
          ),
        )
        .orderBy(desc(expenses.madeAt));
      // ROLE-02: own scope sees only what that person made.
      const shown = found.filter(
        (row) =>
          effectiveGrant(auth.assignments, 'expense.request', row.stationId)?.scope !== 'own' ||
          row.createdBy === auth.userId,
      );
      const ids = shown.map((row) => row.id);
      const statusOf = await statusesOf(tx, ids);
      const counted = shown.map((row) => ({ ...row, status: statusOf(row.id) }));
      const listed = query.status ? counted.filter((row) => row.status === query.status) : counted;

      const decisions = await this.lastDecisions(tx, ids);
      const receipts = new Set(
        ids.length === 0
          ? []
          : (
              await tx
                .select({ entityId: documents.entityId })
                .from(documents)
                .where(
                  and(eq(documents.docType, 'expense_receipt'), inArray(documents.entityId, ids)),
                )
            ).map((row) => row.entityId),
      );
      const names = await namesOf(
        tx,
        listed.map((row) => row.createdBy),
      );
      const approval = await this.approvalNow(tx, auth, [
        ...new Set(listed.map((row) => row.stationId)),
      ]);

      const summaries: ExpenseSummary[] = listed.map((row) => {
        const last = decisions.get(row.id);
        const mayApprove =
          row.status !== 'withdrawn' &&
          row.status !== 'rejected' &&
          approval.approve(row.stationId, row.createdBy, row.amountKobo);
        return {
          id: row.id,
          stationId: row.stationId,
          stationName: row.stationName,
          categoryId: row.categoryId,
          categoryName: row.categoryName,
          amountKobo: row.amountKobo.toString(),
          payee: row.payee,
          source: row.source as ExpenseSummary['source'],
          shiftId: row.shiftId,
          tillSessionId: row.tillSessionId,
          spentOn: row.spentOn,
          tradingDay: row.tradingDay,
          note: row.note,
          madeAt: row.madeAt.toISOString(),
          madeBy: names(row.createdBy) ?? 'Someone no longer here',
          status: row.status,
          decidedBy: last ? decidedByText(last, row.createdBy) : null,
          decidedAt: last ? last.decidedAt.toISOString() : null,
          reason: last?.reason ?? null,
          hasReceipt: receipts.has(row.id),
          may: {
            approve: row.status === 'pending' && mayApprove,
            reject: row.status === 'pending' && mayApprove,
            withdraw: row.status === 'pending' && row.createdBy === auth.userId,
            reverse:
              row.status === 'approved' &&
              approval.reverse(row.stationId, row.createdBy, row.amountKobo),
          },
        };
      });
      return { expenses: summaries, ...figuresOf(counted) };
    });
  }

  /** The latest decision on each expense. */
  private async lastDecisions(tx: TenantTx, ids: readonly string[]) {
    const last = new Map<
      string,
      {
        decision: string;
        decidedBy: string;
        decidedByName: string | null;
        decidedAt: Date;
        reason: string | null;
      }
    >();
    for (let start = 0; start < ids.length; start += 1000) {
      const rows = await tx
        .select({
          expenseId: expenseDecisions.expenseId,
          decision: expenseDecisions.decision,
          decidedBy: expenseDecisions.decidedBy,
          decidedByName: expenseDecisions.decidedByName,
          decidedAt: expenseDecisions.decidedAt,
          reason: expenseDecisions.reason,
        })
        .from(expenseDecisions)
        .where(inArray(expenseDecisions.expenseId, ids.slice(start, start + 1000)))
        .orderBy(asc(expenseDecisions.step));
      for (const row of rows) last.set(row.expenseId, row);
    }
    return last;
  }

  /**
   * EXP1-02, BR-APR-04: whether this person may decide an expense now, as decide() checks it: they hold
   * expense.approve at its station, did not make it, and it is within the station's limit now unless they
   * are an owner or its named approver. A reversal likewise, except that a sole owner may reverse their own
   * when nobody else could decide it (CTO, 1 Jan 2027).
   */
  private async approvalNow(tx: TenantTx, auth: TenantAuth, stationIds: string[]) {
    const settings = await this.settingsNow(tx, stationIds);
    const isOwner = auth.assignments.some((each) => each.role === 'owner');
    const holders = await this.notifications.holdersByStation(tx, 'expense.approve');
    const owners = new Set(await this.notifications.owners(tx));
    const about = (stationId: string, createdBy: string, amountKobo: bigint) => {
      const setting = settings.get(stationId)!;
      return {
        approverId: auth.userId,
        createdBy,
        amountKobo,
        isOwner,
        namedApproverId: setting.namedApproverId,
        limitNowKobo: setting.autoApproveLimitKobo,
      };
    };
    const holds = (stationId: string) =>
      effectiveGrant(auth.assignments, 'expense.approve', stationId) !== null;
    return {
      approve: (stationId: string, createdBy: string, amountKobo: bigint) =>
        holds(stationId) && mayNotApprove(about(stationId, createdBy, amountKobo)) === null,
      reverse: (stationId: string, createdBy: string, amountKobo: bigint) => {
        if (!holds(stationId)) return false;
        const each = about(stationId, createdBy, amountKobo);
        return (
          mayNotReverse({
            ...each,
            someoneElse:
              createdBy === auth.userId &&
              someoneElseMayDecide({ ...each, holders: holders(stationId), owners }),
          }) === null
        );
      },
    };
  }

  /** Each station's limit and named approver in force now; a named approver no longer allowed is none. */
  private async settingsNow(tx: TenantTx, stationIds: readonly string[]) {
    const rows =
      stationIds.length === 0
        ? []
        : await tx
            .select({
              stationId: expenseSettings.stationId,
              effectiveFrom: expenseSettings.effectiveFrom,
              autoApproveLimitKobo: expenseSettings.autoApproveLimitKobo,
              approverId: expenseSettings.approverId,
            })
            .from(expenseSettings)
            .where(inArray(expenseSettings.stationId, [...stationIds]));
    const holders = await this.notifications.holdersByStation(tx, 'expense.approve');
    const now = new Date();
    const found = new Map<
      string,
      {
        autoApproveLimitKobo: bigint;
        approverId: string | null;
        namedApproverId: string | null;
        effectiveFrom: Date | null;
      }
    >();
    for (const stationId of stationIds) {
      const own = rows.filter((row) => row.stationId === stationId);
      const setting = settingInForce(own, now);
      found.set(stationId, {
        autoApproveLimitKobo: setting.autoApproveLimitKobo,
        approverId: setting.approverId,
        // TODO(PRD-GAP) (CTO default, 28 Dec): the named approver must hold expense.approve there.
        namedApproverId:
          setting.approverId && holders(stationId).includes(setting.approverId)
            ? setting.approverId
            : null,
        effectiveFrom:
          own.length > 0 && setting.effectiveFrom.getTime() > 0 ? setting.effectiveFrom : null,
      });
    }
    return found;
  }

  /** EXP1-01: every category, archived ones too, operational first. */
  async categories(auth: TenantAuth): Promise<ExpenseCategory[]> {
    return this.db.withTenant(tenantContext(auth), (tx) => this.allCategories(tx));
  }

  private async allCategories(tx: TenantTx): Promise<ExpenseCategory[]> {
    const rows = await tx
      .select()
      .from(expenseCategories)
      .orderBy(asc(expenseCategories.kind), asc(expenseCategories.name));
    return rows.map(categoryOf).sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind));
  }

  /**
   * EXP1-01: the owner adds a category. TODO(PRD-GAP): names are unique among the categories in use,
   * ignoring case.
   */
  async addCategory(auth: TenantAuth, input: CategoryInput): Promise<ExpenseCategory> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await this.nameIsFree(tx, input.name, null);
      const [row] = await tx
        .insert(expenseCategories)
        .values({ tenantId: auth.tenantId, kind: input.kind, name: input.name })
        .returning();
      const category = categoryOf(row!);
      await this.audit.record(tx, actorOf(auth), {
        action: 'expense.category.add',
        entityType: 'expense_category',
        entityId: category.id,
        before: null,
        after: { kind: category.kind, name: category.name },
      });
      return category;
    });
  }

  /**
   * EXP1-01: the owner renames, archives or brings back a category. Expenses keep their category; a phone
   * offers only those in use. Categories are settings, so the change is audited rather than appended.
   */
  async changeCategory(
    auth: TenantAuth,
    categoryId: string,
    change: CategoryChange,
  ): Promise<ExpenseCategory> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [before] = await tx
        .select()
        .from(expenseCategories)
        .where(eq(expenseCategories.id, categoryId))
        .for('update');
      if (!before) throw new NotFoundException('No such category');
      const archiving = change.archived === undefined ? undefined : change.archived;
      if (change.name !== undefined || archiving === false)
        await this.nameIsFree(tx, change.name ?? before.name, categoryId);
      const [row] = await tx
        .update(expenseCategories)
        .set({
          ...(change.name !== undefined ? { name: change.name } : {}),
          ...(archiving === undefined
            ? {}
            : { archivedAt: archiving ? (before.archivedAt ?? new Date()) : null }),
        })
        .where(eq(expenseCategories.id, categoryId))
        .returning();
      const category = categoryOf(row!);
      await this.audit.record(tx, actorOf(auth), {
        action: 'expense.category.change',
        entityType: 'expense_category',
        entityId: categoryId,
        before: { name: before.name, archived: before.archivedAt !== null },
        after: { name: category.name, archived: category.archived },
      });
      return category;
    });
  }

  private async nameIsFree(tx: TenantTx, name: string, exceptId: string | null): Promise<void> {
    const inUse = await tx
      .select({ id: expenseCategories.id, name: expenseCategories.name })
      .from(expenseCategories)
      .where(isNull(expenseCategories.archivedAt));
    const taken = inUse.some(
      (each) => each.id !== exceptId && each.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw new ConflictException(`There is already a category called ${name}.`);
  }

  /** EXP1-02: each station's limit and named approver now, for the stations this person sees. */
  async settings(auth: TenantAuth): Promise<ExpenseSettingSummary[]> {
    const where = stationsWithPermission(auth.assignments, 'expense.request');
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const list = await tx
        .select({ id: stations.id, name: stations.name })
        .from(stations)
        .where(
          and(
            isNull(stations.archivedAt),
            where === 'all' ? undefined : inArray(stations.id, where),
          ),
        )
        .orderBy(asc(stations.name));
      const now = await this.settingsNow(
        tx,
        list.map((each) => each.id),
      );
      const names = await namesOf(
        tx,
        [...now.values()].flatMap((each) => (each.approverId ? [each.approverId] : [])),
      );
      return list.map((station) => {
        const setting = now.get(station.id)!;
        return {
          stationId: station.id,
          autoApproveLimitKobo: setting.autoApproveLimitKobo.toString(),
          approverId: setting.namedApproverId,
          approverName: setting.namedApproverId ? names(setting.namedApproverId) : null,
          effectiveFrom: setting.effectiveFrom?.toISOString() ?? null,
        };
      });
    });
  }

  /** EXP1-02: who may be named at a station: whoever holds expense.approve there. */
  async approvers(auth: TenantAuth, stationId: string): Promise<ExpenseApproverOption[]> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertStationExists(tx, stationId);
      const ids = await this.notifications.holders(tx, 'expense.approve', stationId);
      const names = await namesOf(tx, ids);
      return ids
        .map((id) => ({ id, name: names(id) ?? 'Unnamed' }))
        .sort((a, b) => a.name.localeCompare(b.name));
    });
  }

  /**
   * EXP1-02: the owner sets a station's limit and named approver from now on. A new row each time, so an
   * expense is still judged by the limit in force when it was made.
   */
  async setSetting(
    auth: TenantAuth,
    stationId: string,
    input: SettingInput,
  ): Promise<ExpenseSettingSummary> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertStationExists(tx, stationId);
      if (input.approver_id) {
        const holders = await this.notifications.holders(tx, 'expense.approve', stationId);
        if (!holders.includes(input.approver_id))
          throw new BadRequestException(
            'The named approver must be someone who approves expenses at this station.',
          );
      }
      const before = (await this.settingsNow(tx, [stationId])).get(stationId)!;
      const [row] = await tx
        .insert(expenseSettings)
        .values({
          tenantId: auth.tenantId,
          stationId,
          autoApproveLimitKobo: input.auto_approve_limit_kobo,
          approverId: input.approver_id ?? null,
          setBy: auth.userId,
        })
        .returning({ id: expenseSettings.id });
      await this.audit.record(tx, actorOf(auth), {
        action: 'expense.setting.set',
        entityType: 'expense_setting',
        entityId: row!.id,
        stationId,
        before: {
          autoApproveLimitKobo: before.autoApproveLimitKobo.toString(),
          approverId: before.namedApproverId,
        },
        after: {
          autoApproveLimitKobo: input.auto_approve_limit_kobo.toString(),
          approverId: input.approver_id ?? null,
        },
      });
    });
    const all = await this.settings(auth);
    return all.find((each) => each.stationId === stationId)!;
  }
}

function categoryOf(row: typeof expenseCategories.$inferSelect): ExpenseCategory {
  return {
    id: row.id,
    kind: row.kind as ExpenseCategory['kind'],
    name: row.name,
    presetKey: row.presetKey,
    archived: row.archivedAt !== null,
  };
}

const kindOrder = (kind: string) => (kind === 'operational' ? 0 : 1);

/** "Approved automatically", "Owner self-approved", "Owner self-reversed", or who decided. */
function decidedByText(
  last: { decision: string; decidedBy: string; decidedByName: string | null },
  createdBy: string,
): string {
  if (last.decision === 'auto_approved') return 'Approved automatically';
  if (last.decision === 'self_approved') return 'Owner self-approved';
  if (selfReversed(last, createdBy)) return 'Owner self-reversed';
  return last.decidedByName ?? 'Someone no longer here';
}
