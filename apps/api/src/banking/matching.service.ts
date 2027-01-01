import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  bankAccounts,
  bankMatches,
  bankMatchUndos,
  bankStatementLines,
  bankStatementReversals,
  bankStatements,
  eq,
  fuelSales,
  fuelSaleVoids,
  gte,
  inArray,
  isNull,
  lte,
  martSalePayments,
  martSales,
  martSaleVoids,
  shifts,
  stations,
  type SQL,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { matchCandidates, tradingDayOf, type Matchable } from '@dip-ledger/domain';
import {
  TRANSFER_CHOICES,
  TRANSFERS_LISTED,
  type BankLine,
  type bankMatchInput,
  type TransferMatching,
  type TransferRecord,
  type TransferRecordKind,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { anyId } from '../common/any-id.js';
import { groupBy } from '../common/group-by.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { dailyFigures } from '../reports/daily-figures.js';
import { refuse } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import {
  accountText,
  assertPeriod,
  assertSeesStatements,
  lockStatements,
  todayOf,
} from './bank-access.js';

type Input = (typeof bankMatchInput)['_output'];

/** A recorded transfer before names and matches are put to it. */
interface Recorded {
  kind: TransferRecordKind;
  id: string;
  stationId: string;
  stationName: string;
  day: string;
  at: Date | null;
  amountKobo: bigint;
  reference: string | null;
  by: string;
}

interface Match {
  id: string;
  lineId: string;
  kind: TransferRecordKind;
  recordId: string;
  amountKobo: bigint;
  by: string;
  at: Date;
}

const keyOf = (record: { kind: string; id: string }) => `${record.kind}:${record.id}`;
const calendarDay = (at: Date) => tradingDayOf(at, '00:00');
const plusDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * How far past the period both sides are read: a transfer at its edge fits a line one day on, and that line may fit
 * another transfer one day on again, so that none is suggested that has a rival just outside.
 */
const MARGIN_DAYS = 2;

/**
 * RPT-09, BR-SHF-10 (P1.7, ADR 0026): transfers recorded at the stations against the lines of the bank. A person
 * confirms every match. A match is a row of its own: it touches no sale, shift, till or difference.
 */
@Injectable()
export class MatchingService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  page(auth: TenantAuth, { from, to }: { from: string; to: string }): Promise<TransferMatching> {
    assertSeesStatements(auth);
    assertPeriod(from, to);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const wide = { from: plusDays(from, -MARGIN_DAYS), to: plusDays(to, MARGIN_DAYS) };
      const records = await recordsBetween(tx, wide);
      const lines = await linesOf(
        tx,
        and(gte(bankStatementLines.lineDay, wide.from), lte(bankStatementLines.lineDay, wide.to))!,
      );
      const lineIds = lines.map((line) => line.id);
      const matches = await matchesOf(tx, { lineIds, recordIds: records.map(({ id }) => id) });
      const statements = await tx
        .select({
          account: bankAccounts,
          from: bankStatements.fromDay,
          to: bankStatements.toDay,
        })
        .from(bankStatements)
        .innerJoin(bankAccounts, eq(bankAccounts.id, bankStatements.bankAccountId))
        .leftJoin(bankStatementReversals, eq(bankStatementReversals.statementId, bankStatements.id))
        .where(isNull(bankStatementReversals.id));
      const nameOf = await namesOf(tx, [
        ...records.map((record) => record.by),
        ...matches.map((match) => match.by),
      ]);

      const taken = new Map<string, bigint>();
      for (const match of matches) {
        const key = keyOf({ kind: match.kind, id: match.recordId });
        taken.set(key, (taken.get(key) ?? 0n) + match.amountKobo);
      }
      const shown = (record: Recorded): TransferRecord => ({
        kind: record.kind,
        id: record.id,
        stationName: record.stationName,
        day: record.day,
        at: record.at?.toISOString() ?? null,
        amountKobo: record.amountKobo.toString(),
        openKobo: (record.amountKobo - (taken.get(keyOf(record)) ?? 0n)).toString(),
        reference: record.reference,
        by: nameOf(record.by),
        covered: statements.some((each) => each.from <= record.day && record.day <= each.to),
      });

      const matchedLines = new Set(matches.map((match) => match.lineId));
      const openRecords = records.filter(
        (record) => record.amountKobo > (taken.get(keyOf(record)) ?? 0n),
      );
      const openLines = lines.filter((line) => line.amountKobo > 0n && !matchedLines.has(line.id));
      const { suggested, linesFor, recordsFor } = matchCandidates(
        openRecords.map((record): Matchable => ({
          id: keyOf(record),
          day: record.day,
          amountKobo: record.amountKobo - (taken.get(keyOf(record)) ?? 0n),
        })),
        openLines,
      );
      const recordByKey = new Map(records.map((record) => [keyOf(record), record]));
      const lineById = new Map(lines.map((line) => [line.id, line]));
      const inPeriod = ({ day }: { day: string }) => from <= day && day <= to;
      const suggestedKeys = new Set(
        suggested.flatMap(({ recordId, lineId }) => [recordId, lineId]),
      );
      const pairs = suggested
        .map(({ recordId, lineId }) => ({
          record: recordByKey.get(recordId)!,
          line: lineById.get(lineId)!,
        }))
        .filter(({ record, line }) => inPeriod(record) || inPeriod(line));
      const recordedOnly = openRecords.filter(
        (record) => inPeriod(record) && !suggestedKeys.has(keyOf(record)),
      );
      const bankOnly = openLines.filter((line) => inPeriod(line) && !suggestedKeys.has(line.id));
      const matched = matches
        .map((match) => ({ match, line: lineById.get(match.lineId) }))
        .filter((each): each is { match: Match; line: Line } =>
          Boolean(each.line && inPeriod(each.line)),
        );

      // What a person may choose for a line: the same amount, or a shift's total with as much still open.
      const choosable = new Set(recordedOnly.map(keyOf));
      const openOf = (record: Recorded) => record.amountKobo - (taken.get(keyOf(record)) ?? 0n);
      const totals = recordedOnly.filter((record) => record.kind === 'shift_total');
      const sameAmount = groupBy(
        recordedOnly.filter((record) => record.kind !== 'shift_total'),
        (record) => record.amountKobo.toString(),
      );
      const named = new Set<string>();
      // Each day read once: a line may have hundreds of the same amount to put in order.
      const numberOf = new Map<string, number>();
      const dayNumber = (day: string) => {
        const known = numberOf.get(day) ?? Date.parse(day) / 86_400_000;
        numberOf.set(day, known);
        return known;
      };
      const choicesFor = (line: Line) => {
        const near = (recordsFor.get(line.id) ?? []).filter((key) => choosable.has(key));
        const mayBe = near.slice(0, TRANSFER_CHOICES);
        const isNear = new Set(near);
        const others = [
          ...(sameAmount.get(line.amountKobo.toString()) ?? []),
          ...totals.filter((record) => openOf(record) >= line.amountKobo),
        ]
          .map((record) => ({
            key: keyOf(record),
            away: Math.abs(dayNumber(record.day) - dayNumber(line.day)),
          }))
          .filter(({ key }) => !isNear.has(key))
          .sort((a, b) => a.away - b.away)
          .slice(0, TRANSFER_CHOICES)
          .map(({ key }) => key);
        for (const key of [...mayBe, ...others]) named.add(key);
        return { mayBe, others };
      };
      const first = <T>(list: readonly T[]) => list.slice(0, TRANSFERS_LISTED);
      const bankRows = first(bankOnly).map((line) => ({ ...shownLine(line), ...choicesFor(line) }));
      return {
        suggested: first(pairs).map(({ record, line }) => ({
          record: shown(record),
          line: shownLine(line),
        })),
        recordedOnly: first(recordedOnly).map((record) => ({
          ...shown(record),
          mayBe: (linesFor.get(keyOf(record)) ?? []).slice(0, TRANSFER_CHOICES),
        })),
        bankOnly: bankRows,
        choices: [...named].map((key) => shown(recordByKey.get(key)!)),
        matched: first(matched).map(({ match, line }) => {
          const record = recordByKey.get(keyOf({ kind: match.kind, id: match.recordId }));
          return {
            id: match.id,
            line: shownLine(line),
            record: record ? shown(record) : null,
            by: nameOf(match.by),
            at: match.at.toISOString(),
          };
        }),
        counts: {
          suggested: pairs.length,
          recordedOnly: recordedOnly.length,
          bankOnly: bankOnly.length,
          matched: matched.length,
        },
        known: [...new Map(statements.map((each) => [each.account.id, each.account])).values()]
          .map((account) => ({
            accountText: accountText(account),
            to: statements
              .filter((each) => each.account.id === account.id)
              .reduce((last, each) => (each.to > last ? each.to : last), ''),
          }))
          .sort((a, b) => a.accountText.localeCompare(b.accountText)),
      };
    });
  }

  /**
   * RPT-09: the person's matches, one or all the suggested ones at once; all of them or none. The amounts must be the
   * same, on any day: the day is for suggesting. A shift recorded as totals takes lines until its total is reached.
   */
  match(auth: TenantAuth, { pairs }: Input, now = new Date()): Promise<void> {
    assertSeesStatements(auth);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await lockStatements(tx, auth);
      const lines = new Map(
        (
          await linesOf(
            tx,
            inArray(
              bankStatementLines.id,
              pairs.map((pair) => pair.lineId),
            ),
          )
        ).map((line) => [line.id, line]),
      );
      const records = new Map(
        (await recordsById(tx, pairs)).map((record) => [keyOf(record), record]),
      );
      const matches = await matchesOf(tx, {
        lineIds: [...lines.keys()],
        recordIds: [...records.values()].map((record) => record.id),
      });
      const takenLines = new Set(matches.map((match) => match.lineId));
      const open = new Map(
        [...records].map(([key, record]) => [
          key,
          matches
            .filter((match) => keyOf({ kind: match.kind, id: match.recordId }) === key)
            .reduce((left, match) => left - match.amountKobo, record.amountKobo),
        ]),
      );
      const tradingDay = await todayOf(tx, now);
      const rows = pairs.map(({ lineId, kind, recordId }) => {
        const key = keyOf({ kind, id: recordId });
        const line = lines.get(lineId);
        const record = records.get(key);
        if (!line || !record) throw new NotFoundException('No such line or transfer');
        const left = open.get(key)!;
        if (takenLines.has(lineId) || left <= 0n)
          refuse('ALREADY_MATCHED', 'One of them is matched already. Look at the lists again.');
        if (
          line.amountKobo <= 0n ||
          (kind === 'shift_total' ? line.amountKobo > left : line.amountKobo !== record.amountKobo)
        )
          refuse('AMOUNTS_DIFFER', 'The amounts are not the same');
        takenLines.add(lineId);
        open.set(key, left - line.amountKobo);
        return {
          tenantId: auth.tenantId,
          lineId,
          recordKind: kind,
          recordId,
          stationId: record.stationId,
          amountKobo: line.amountKobo,
          tradingDay,
          matchedBy: auth.userId,
          matchedAt: now,
        };
      });
      const made = await tx.insert(bankMatches).values(rows).returning({ id: bankMatches.id });
      for (const [index, { id }] of made.entries()) {
        const row = rows[index]!;
        await this.audit.record(tx, actorOf(auth), {
          action: 'bank_match.make',
          entityType: 'bank_match',
          entityId: id,
          stationId: row.stationId,
          before: null,
          // By their ids only: what a bank's line says, its amount included, is in no log.
          after: { lineId: row.lineId, recordKind: row.recordKind, recordId: row.recordId },
        });
      }
    });
  }

  /** RPT-09: takes a match back; the line and the transfer are open again. */
  undo(auth: TenantAuth, matchId: string, now = new Date()): Promise<void> {
    assertSeesStatements(auth);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await lockStatements(tx, auth);
      const [match] = await tx.select().from(bankMatches).where(eq(bankMatches.id, matchId));
      if (!match) throw new NotFoundException('No such match');
      const [done] = await tx
        .select({ id: bankMatchUndos.id })
        .from(bankMatchUndos)
        .where(eq(bankMatchUndos.matchId, matchId));
      if (done) refuse('ALREADY_UNDONE', 'This match is already undone');
      await tx.insert(bankMatchUndos).values({
        tenantId: auth.tenantId,
        matchId,
        tradingDay: await todayOf(tx, now),
        undoneBy: auth.userId,
        undoneAt: now,
      });
      await this.audit.record(tx, actorOf(auth), {
        action: 'bank_match.undo',
        entityType: 'bank_match',
        entityId: matchId,
        stationId: match.stationId,
        before: {
          lineId: match.lineId,
          recordKind: match.recordKind,
          recordId: match.recordId,
        },
        after: null,
      });
    });
  }
}

interface Line extends Matchable {
  accountText: string;
  narration: string;
  reference: string | null;
}

const shownLine = (line: Line): BankLine => ({
  id: line.id,
  accountText: line.accountText,
  day: line.day,
  amountKobo: line.amountKobo.toString(),
  narration: line.narration,
  reference: line.reference,
});

/** Lines of statements that were not taken back. */
async function linesOf(tx: TenantTx, where: SQL): Promise<Line[]> {
  const rows = await tx
    .select({ line: bankStatementLines, account: bankAccounts })
    .from(bankStatementLines)
    .innerJoin(bankAccounts, eq(bankAccounts.id, bankStatementLines.bankAccountId))
    .leftJoin(
      bankStatementReversals,
      eq(bankStatementReversals.statementId, bankStatementLines.statementId),
    )
    .where(and(where, isNull(bankStatementReversals.id)))
    .orderBy(bankStatementLines.lineDay, bankStatementLines.fileRow, bankStatementLines.id);
  return rows.map(({ line, account }) => ({
    id: line.id,
    day: line.lineDay,
    amountKobo: line.amountKobo,
    accountText: accountText(account),
    narration: line.narration,
    reference: line.reference,
  }));
}

/** The matches that stand, of any of these lines or records. */
async function matchesOf(
  tx: TenantTx,
  of: { lineIds: readonly string[]; recordIds: readonly string[] },
): Promise<Match[]> {
  const found = new Map<string, Match>();
  for (const [column, ids] of [
    [bankMatches.lineId, of.lineIds],
    [bankMatches.recordId, of.recordIds],
  ] as const) {
    if (ids.length === 0) continue;
    const rows = await tx
      .select({ match: bankMatches })
      .from(bankMatches)
      .leftJoin(bankMatchUndos, eq(bankMatchUndos.matchId, bankMatches.id))
      .where(and(anyId(column, ids), isNull(bankMatchUndos.id)));
    for (const { match } of rows)
      found.set(match.id, {
        id: match.id,
        lineId: match.lineId,
        kind: match.recordKind as TransferRecordKind,
        recordId: match.recordId,
        amountKobo: match.amountKobo,
        by: match.matchedBy,
        at: match.matchedAt,
      });
  }
  return [...found.values()];
}

/** Days and ids are plain letters and digits; localeCompare takes many times as long for thousands. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Transfers paid on these days of the calendar. Their trading day is the same one, or the one before. */
async function recordsBetween(
  tx: TenantTx,
  { from, to }: { from: string; to: string },
): Promise<Recorded[]> {
  const days = { from: plusDays(from, -1), to };
  const dayShifts = await tx
    .select({ id: shifts.id })
    .from(shifts)
    .where(and(gte(shifts.tradingDay, days.from), lte(shifts.tradingDay, days.to)));
  const [fuel, shop] = [
    await fuelTransfers(
      tx,
      anyId(
        fuelSales.shiftId,
        dayShifts.map((shift) => shift.id),
      ),
    ),
    await shopTransfers(
      tx,
      and(gte(martSales.tradingDay, days.from), lte(martSales.tradingDay, days.to))!,
    ),
  ];
  const records = [...fuel, ...shop, ...(await shiftTotals(tx, { from, to }))];
  return records
    .filter((record) => from <= record.day && record.day <= to)
    .sort(
      (a, b) =>
        byText(a.day, b.day) ||
        (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0) ||
        byText(a.id, b.id),
    );
}

async function recordsById(
  tx: TenantTx,
  pairs: readonly { kind: TransferRecordKind; recordId: string }[],
): Promise<Recorded[]> {
  const ids = (kind: TransferRecordKind) => [
    ...new Set(pairs.filter((pair) => pair.kind === kind).map((pair) => pair.recordId)),
  ];
  const found: Recorded[] = [];
  const fuel = ids('fuel_sale');
  if (fuel.length > 0) found.push(...(await fuelTransfers(tx, inArray(fuelSales.id, fuel))));
  const shop = ids('shop_payment');
  if (shop.length > 0) found.push(...(await shopTransfers(tx, inArray(martSalePayments.id, shop))));
  const totals = ids('shift_total');
  if (totals.length > 0) {
    const rows = await tx
      .select({ day: shifts.tradingDay })
      .from(shifts)
      .where(inArray(shifts.id, totals));
    for (const day of new Set(rows.map((row) => row.day)))
      found.push(
        ...(await shiftTotals(tx, { from: day, to: day })).filter(({ id }) => totals.includes(id)),
      );
  }
  return found;
}

async function fuelTransfers(tx: TenantTx, where: SQL): Promise<Recorded[]> {
  const rows = await tx
    .select({
      sale: {
        id: fuelSales.id,
        stationId: fuelSales.stationId,
        soldAt: fuelSales.soldAt,
        amountKobo: fuelSales.amountKobo,
        reference: fuelSales.reference,
        createdBy: fuelSales.createdBy,
      },
      stationName: stations.name,
    })
    .from(fuelSales)
    .innerJoin(stations, eq(stations.id, fuelSales.stationId))
    .leftJoin(fuelSaleVoids, eq(fuelSaleVoids.saleId, fuelSales.id))
    .where(and(where, eq(fuelSales.method, 'transfer'), isNull(fuelSaleVoids.id)));
  return rows.map(({ sale, stationName }) => ({
    kind: 'fuel_sale',
    id: sale.id,
    stationId: sale.stationId,
    stationName,
    day: calendarDay(sale.soldAt),
    at: sale.soldAt,
    amountKobo: sale.amountKobo,
    reference: sale.reference,
    by: sale.createdBy,
  }));
}

async function shopTransfers(tx: TenantTx, where: SQL): Promise<Recorded[]> {
  const rows = await tx
    .select({
      payment: {
        id: martSalePayments.id,
        amountKobo: martSalePayments.amountKobo,
        reference: martSalePayments.reference,
      },
      sale: {
        stationId: martSales.stationId,
        soldAt: martSales.soldAt,
        receiptNo: martSales.receiptNo,
        createdBy: martSales.createdBy,
      },
      stationName: stations.name,
    })
    .from(martSalePayments)
    .innerJoin(martSales, eq(martSales.id, martSalePayments.saleId))
    .innerJoin(stations, eq(stations.id, martSales.stationId))
    .leftJoin(martSaleVoids, eq(martSaleVoids.saleId, martSales.id))
    .where(and(where, eq(martSalePayments.method, 'transfer'), isNull(martSaleVoids.id)));
  return rows.map(({ payment, sale, stationName }) => ({
    kind: 'shop_payment',
    id: payment.id,
    stationId: sale.stationId,
    stationName,
    day: calendarDay(sale.soldAt),
    at: sale.soldAt,
    amountKobo: payment.amountKobo,
    reference: payment.reference ?? sale.receiptNo,
    by: sale.createdBy,
  }));
}

/**
 * SHF-07: a shift recorded as totals has one transfer figure, from its latest count (the daily figures).
 * TODO(PRD-GAP): how are its transfers reconciled, when no single one is recorded? Meanwhile several lines make it up.
 */
async function shiftTotals(
  tx: TenantTx,
  { from, to }: { from: string; to: string },
): Promise<Recorded[]> {
  const rows = await tx
    .selectDistinct({ id: stations.id, name: stations.name })
    .from(shifts)
    .innerJoin(stations, eq(stations.id, shifts.stationId))
    .where(
      and(eq(shifts.mode, 'totals'), gte(shifts.tradingDay, from), lte(shifts.tradingDay, to)),
    );
  if (rows.length === 0) return [];
  const name = new Map(rows.map((row) => [row.id, row.name]));
  const days = await dailyFigures(tx, { stationIds: [...name.keys()], from, to });
  return days
    .flatMap((day) => day.shifts)
    .flatMap((shift) =>
      shift.mode === 'totals' && shift.count && shift.count.transferKobo > 0n
        ? [
            {
              kind: 'shift_total' as const,
              id: shift.shiftId,
              stationId: shift.stationId,
              stationName: name.get(shift.stationId)!,
              day: shift.tradingDay,
              at: null,
              amountKobo: shift.count.transferKobo,
              reference: null,
              by: shift.attendantId,
            },
          ]
        : [],
    );
}
