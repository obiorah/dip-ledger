import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  bankAccounts,
  desc,
  documents,
  eq,
  gte,
  inArray,
  lodgementDays,
  lodgementReversals,
  lodgements,
  lte,
  or,
  sql,
  stations,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { splitLodgement, tradingDayOf } from '@dip-ledger/domain';
import type {
  Lodgement,
  lodgementInput,
  LodgementsPage,
  lodgementStartInput,
  lodgementsQuery,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { refuse } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { accountText, assertPeriod, bankStations, mayRecordAt, todayOf } from './bank-access.js';
import { lodgementDaysOf, runningTotals } from './lodgement-days.js';

type Query = (typeof lodgementsQuery)['_output'];
type Input = (typeof lodgementInput)['_output'];

/** What is lodged for a station changes one writer at a time, so two lodgements never fill the same day. */
const lockStation = (tx: TenantTx, stationId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`lodgements:${stationId}`}))`);

/**
 * RPT-09 (P1.7, ADR 0025): the cash taken to the bank. Each trading day's cash to lodge comes from the daily figures
 * (RPT-13). A lodgement never changes: a wrong one is reversed with a reason and recorded again.
 */
@Injectable()
export class LodgementsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  async page(auth: TenantAuth, { from, to, stationId }: Query): Promise<LodgementsPage> {
    assertPeriod(from, to);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const shown = await bankStations(tx, auth, stationId);
      const stationIds = shown.map((station) => station.id);
      const totals = await runningTotals(tx, { stationIds, from });
      const days = await lodgementDaysOf(tx, { stationIds, from, to }, totals);
      return {
        starts: totals.map(({ broughtForwardKobo, ...start }) => ({
          ...start,
          broughtForwardKobo: broughtForwardKobo?.toString() ?? null,
        })),
        days: days.map((day) => ({
          stationId: day.stationId,
          tradingDay: day.tradingDay,
          toLodgeKobo: day.toLodgeKobo?.toString() ?? null,
          lodgedKobo: day.lodgedKobo.toString(),
          differenceKobo: day.differenceKobo.toString(),
          runningKobo: day.runningKobo?.toString() ?? null,
          final: day.notFinal.length === 0,
        })),
        lodgements: await this.list(tx, shown, from, to),
      };
    });
  }

  /**
   * RPT-09: cash paid into a bank account. Lodging more than there was is shown, never refused: the cash is in the
   * bank whatever the records say. The same slip typed twice is refused.
   */
  record(auth: TenantAuth, input: Input, now = new Date()): Promise<void> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await bankStations(tx, auth, input.stationId);
      if (!station || !mayRecordAt(auth, station.id))
        throw new NotFoundException('No such station');
      await lockStation(tx, station.id);
      const [known] = await tx
        .select({ stationId: lodgements.stationId })
        .from(lodgements)
        .where(eq(lodgements.id, input.id));
      if (known) {
        if (known.stationId !== station.id) throw new NotFoundException();
        return;
      }
      const [account] = await tx
        .select()
        .from(bankAccounts)
        .where(eq(bankAccounts.id, input.bankAccountId));
      if (!account) throw new NotFoundException('No such bank account');
      if (account.archivedAt) refuse('ACCOUNT_ARCHIVED', 'That bank account is archived');
      if (input.lodgedOn > tradingDayOf(now, '00:00'))
        refuse('LODGED_AHEAD', 'The day it was lodged cannot be after today');
      const tradingDays = [...input.tradingDays].sort();
      const first = tradingDays[0]!;
      const last = tradingDays.at(-1)!;
      if (last > input.lodgedOn)
        refuse('DAY_AFTER_LODGED', 'The trading days cannot be after the day it was lodged');
      assertPeriod(first, last);
      await this.assertNotTwice(tx, input);

      const days = await lodgementDaysOf(tx, { stationIds: [station.id], from: first, to: last });
      const shares = splitLodgement(
        input.amountKobo,
        days
          .filter((day) => tradingDays.includes(day.tradingDay))
          .map((day) => ({
            day: day.tradingDay,
            toLodgeKobo: day.toLodgeKobo ?? 0n,
            lodgedKobo: day.lodgedKobo,
          })),
      );
      await tx.insert(lodgements).values({
        id: input.id,
        tenantId: auth.tenantId,
        stationId: station.id,
        bankAccountId: account.id,
        amountKobo: input.amountKobo,
        reference: input.reference,
        lodgedOn: input.lodgedOn,
        note: input.note,
        tradingDay: await todayOf(tx, now),
        createdBy: auth.userId,
        createdAt: now,
      });
      await tx.insert(lodgementDays).values(
        shares.map((share) => ({
          tenantId: auth.tenantId,
          stationId: station.id,
          lodgementId: input.id,
          coveredDay: share.day,
          amountKobo: share.amountKobo,
        })),
      );
      await this.audit.record(tx, actorOf(auth), {
        action: 'lodgement.record',
        entityType: 'lodgement',
        entityId: input.id,
        stationId: station.id,
        before: null,
        after: {
          bankAccount: accountText(account),
          amountKobo: input.amountKobo.toString(),
          reference: input.reference,
          lodgedOn: input.lodgedOn,
          days: shares.map(({ day, amountKobo }) => ({ day, amountKobo: amountKobo.toString() })),
        },
      });
    });
  }

  /** RPT-09: a wrong lodgement is taken back with a reason. It stays in the list and counts nowhere. */
  reverse(auth: TenantAuth, lodgementId: string, reason: string, now = new Date()): Promise<void> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [lodgement] = await tx.select().from(lodgements).where(eq(lodgements.id, lodgementId));
      if (!lodgement || !mayRecordAt(auth, lodgement.stationId))
        throw new NotFoundException('No such lodgement');
      await lockStation(tx, lodgement.stationId);
      const [done] = await tx
        .select({ id: lodgementReversals.id })
        .from(lodgementReversals)
        .where(eq(lodgementReversals.lodgementId, lodgementId));
      if (done) refuse('ALREADY_REVERSED', 'This lodgement is already reversed');
      await tx.insert(lodgementReversals).values({
        tenantId: auth.tenantId,
        stationId: lodgement.stationId,
        lodgementId,
        reason,
        tradingDay: await todayOf(tx, now),
        reversedBy: auth.userId,
        reversedAt: now,
      });
      await this.audit.record(tx, actorOf(auth), {
        action: 'lodgement.reverse',
        entityType: 'lodgement',
        entityId: lodgementId,
        stationId: lodgement.stationId,
        before: {
          amountKobo: lodgement.amountKobo.toString(),
          reference: lodgement.reference,
          lodgedOn: lodgement.lodgedOn,
        },
        after: { reason },
      });
    });
  }

  /**
   * RPT-09 (CTO, 1 Jan 2027): the owner lets a station's running total start later than its first lodgement, or there
   * again (null). Only what is shown changes: no lodgement and no day's difference does.
   */
  setStart(
    auth: TenantAuth,
    { stationId, startDay }: (typeof lodgementStartInput)['_output'],
    now = new Date(),
  ): Promise<void> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await bankStations(tx, auth, stationId);
      if (startDay && startDay > (await todayOf(tx, now)))
        refuse('START_AHEAD', 'The start day cannot be after today');
      const [before] = await tx
        .select({ startDay: stations.lodgementsStart })
        .from(stations)
        .where(eq(stations.id, station!.id))
        .for('update');
      await tx
        .update(stations)
        .set({ lodgementsStart: startDay })
        .where(eq(stations.id, station!.id));
      await this.audit.record(tx, actorOf(auth), {
        action: 'settings.lodgements_start',
        entityType: 'station',
        entityId: station!.id,
        stationId: station!.id,
        before: { startDay: before!.startDay },
        after: { startDay },
      });
    });
  }

  private async assertNotTwice(tx: TenantTx, input: Input): Promise<void> {
    // One slip has one account, whichever station typed it: its writers queue on the account.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`lodgement_slips:${input.bankAccountId}`}))`,
    );
    const [same] = await tx
      .select({ id: lodgements.id })
      .from(lodgements)
      .leftJoin(lodgementReversals, eq(lodgementReversals.lodgementId, lodgements.id))
      .where(
        and(
          eq(lodgements.bankAccountId, input.bankAccountId),
          eq(lodgements.lodgedOn, input.lodgedOn),
          eq(lodgements.amountKobo, input.amountKobo),
          sql`lower(${lodgements.reference}) = lower(${input.reference})`,
          sql`${lodgementReversals.id} IS NULL`,
        ),
      );
    if (same)
      refuse(
        'LODGEMENT_KNOWN',
        'A lodgement with the same account, day, amount and reference is already recorded',
      );
  }

  private async list(
    tx: TenantTx,
    shown: readonly { id: string; name: string }[],
    from: string,
    to: string,
  ): Promise<Lodgement[]> {
    if (shown.length === 0) return [];
    const stationIds = shown.map((station) => station.id);
    const forPeriod = tx
      .select({ id: lodgementDays.lodgementId })
      .from(lodgementDays)
      .where(and(gte(lodgementDays.coveredDay, from), lte(lodgementDays.coveredDay, to)));
    const rows = await tx
      .select({ lodgement: lodgements, account: bankAccounts, reversal: lodgementReversals })
      .from(lodgements)
      .innerJoin(bankAccounts, eq(bankAccounts.id, lodgements.bankAccountId))
      .leftJoin(lodgementReversals, eq(lodgementReversals.lodgementId, lodgements.id))
      .where(
        and(
          inArray(lodgements.stationId, stationIds),
          or(
            and(gte(lodgements.lodgedOn, from), lte(lodgements.lodgedOn, to)),
            inArray(lodgements.id, forPeriod),
          ),
        ),
      )
      .orderBy(desc(lodgements.lodgedOn), desc(lodgements.createdAt), asc(lodgements.id));
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.lodgement.id);
    const days = await tx
      .select()
      .from(lodgementDays)
      .where(inArray(lodgementDays.lodgementId, ids))
      .orderBy(asc(lodgementDays.coveredDay));
    const slips = await tx
      .selectDistinct({ id: documents.entityId })
      .from(documents)
      .where(and(eq(documents.docType, 'lodgement_slip'), inArray(documents.entityId, ids)));
    const nameOf = await namesOf(
      tx,
      rows.flatMap(({ lodgement, reversal }) => [
        lodgement.createdBy,
        ...(reversal ? [reversal.reversedBy] : []),
      ]),
    );
    const station = new Map(shown.map((each) => [each.id, each.name]));
    return rows.map(({ lodgement, account, reversal }) => ({
      id: lodgement.id,
      stationId: lodgement.stationId,
      stationName: station.get(lodgement.stationId)!,
      accountText: accountText(account),
      amountKobo: lodgement.amountKobo.toString(),
      reference: lodgement.reference,
      lodgedOn: lodgement.lodgedOn,
      note: lodgement.note,
      days: days
        .filter((day) => day.lodgementId === lodgement.id)
        .map((day) => ({ tradingDay: day.coveredDay, amountKobo: day.amountKobo.toString() })),
      recordedBy: nameOf(lodgement.createdBy),
      recordedAt: lodgement.createdAt.toISOString(),
      reversal: reversal && {
        reason: reversal.reason,
        by: nameOf(reversal.reversedBy),
        at: reversal.reversedAt.toISOString(),
      },
      hasSlip: slips.some((slip) => slip.id === lodgement.id),
    }));
  }
}
