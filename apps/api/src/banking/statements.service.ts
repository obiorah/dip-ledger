import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  bankAccounts,
  bankMatches,
  bankMatchUndos,
  bankStatementLines,
  bankStatementReversals,
  bankStatements,
  desc,
  eq,
  gte,
  isNull,
  lte,
  sql,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  addableLines,
  guessColumns,
  headingsOf,
  newLines,
  parseCsv,
  readStatement,
  rememberedColumns,
  STATEMENT_MAX_BYTES,
  statementLineKey,
  tradingDayOf,
  type ReadStatement,
  type SameLines,
  type StatementColumns,
  type StatementLine,
} from '@dip-ledger/domain';
import {
  statementColumns,
  type BankStatement,
  type statementImportInput,
  type StatementPreview,
  type statementPreviewInput,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { refuse } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { accountText, assertSeesStatements, lockStatements, todayOf } from './bank-access.js';

type PreviewInput = (typeof statementPreviewInput)['_output'];
type ImportInput = (typeof statementImportInput)['_output'];
type Account = typeof bankAccounts.$inferSelect;

/** How much of the file the person sees to choose the columns by. */
const SHOWN_ROWS = 12;
const INSERT_AT_ONCE = 1000;

/** The statements of an account that were not taken back. */
const live = (tx: TenantTx, bankAccountId: string) =>
  tx
    .select({
      id: bankStatements.id,
      from: bankStatements.fromDay,
      to: bankStatements.toDay,
    })
    .from(bankStatements)
    .leftJoin(bankStatementReversals, eq(bankStatementReversals.statementId, bankStatements.id))
    .where(and(eq(bankStatements.bankAccountId, bankAccountId), isNull(bankStatementReversals.id)));

/**
 * RPT-09 (P1.7, ADR 0026): importing a bank's statement. The person chooses the columns and sees the first lines before
 * anything is kept; then every line is imported or none. What the lines say is in no log and no error message.
 */
@Injectable()
export class StatementsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  /** Keeps nothing. */
  preview(auth: TenantAuth, input: PreviewInput, now = new Date()): Promise<StatementPreview> {
    assertSeesStatements(auth);
    assertText(input.text);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const account = await this.account(tx, input.bankAccountId);
      const rows = parseCsv(input.text);
      const remembered = rememberedColumns(rows, layoutOf(account));
      const columns = input.columns ?? remembered ?? guessColumns(rows);
      const shown = {
        rows: rows
          .slice(0, Math.max(SHOWN_ROWS, (columns?.headingRow ?? 0) + SHOWN_ROWS))
          .map((row) => row.slice(0, 50).map((cell) => cell.slice(0, 200))),
        columns,
        remembered: input.columns === null && remembered !== null,
      };
      if (!columns)
        return {
          ...shown,
          lines: [],
          problems: [],
          moreProblems: 0,
          summary: null,
          unsure: [],
        };
      const read = readStatement(input.text, columns, calendarDay(now), input.leaveOut);
      const groups = read.problems.length > 0 ? [] : await this.compare(tx, account.id, read.lines);
      const sure = groups.filter((group) => !group.unsure);
      const sum = (lines: readonly StatementLine[]) =>
        lines.reduce((total, line) => total + line.amountKobo, 0n);
      const days = span(read.lines);
      return {
        ...shown,
        lines: read.lines.slice(0, 10).map(shownLine),
        problems: read.problems,
        moreProblems: read.moreProblems,
        summary: days && {
          ...days,
          lines: read.lines.length,
          inKobo: sum(read.lines.filter((line) => line.amountKobo > 0n)).toString(),
          outKobo: (-sum(read.lines.filter((line) => line.amountKobo < 0n))).toString(),
          added: sure.reduce((total, group) => total + group.add, 0),
          known: sure.reduce((total, group) => total + group.inFile - group.add, 0),
          passedOver: read.passedOver,
        },
        unsure: groups
          .filter((group) => group.unsure)
          .map((group) => ({
            ...shownLine(group.line),
            inFile: group.inFile,
            known: group.known,
            ...addableLines(group),
          })),
      };
    });
  }

  import(auth: TenantAuth, input: ImportInput, now = new Date()): Promise<BankStatement> {
    assertSeesStatements(auth);
    assertText(input.text);
    return quietly(() =>
      this.db.withTenant(tenantContext(auth), async (tx) => {
        const account = await this.account(tx, input.bankAccountId);
        await lockStatements(tx, auth);
        const [known] = await tx
          .select({ accountId: bankStatements.bankAccountId })
          .from(bankStatements)
          .where(eq(bankStatements.id, input.id));
        if (known) {
          if (known.accountId !== account.id) throw new NotFoundException();
          return this.one(tx, input.id);
        }
        if (account.archivedAt) refuse('ACCOUNT_ARCHIVED', 'That bank account is archived');
        const read = readStatement(input.text, input.columns, calendarDay(now), input.leaveOut);
        assertNoProblems(read);
        const groups = await this.compare(tx, account.id, read.lines);
        const added = toAdd(read.lines, groups, input.decisions);
        const days = span(read.lines)!;
        await tx.insert(bankStatements).values({
          id: input.id,
          tenantId: auth.tenantId,
          bankAccountId: account.id,
          fileName: input.fileName,
          fromDay: days.from,
          toDay: days.to,
          linesInFile: read.lines.length,
          linesAdded: added.length,
          tradingDay: await todayOf(tx, now),
          createdBy: auth.userId,
          createdAt: now,
        });
        for (let start = 0; start < added.length; start += INSERT_AT_ONCE)
          await tx.insert(bankStatementLines).values(
            added.slice(start, start + INSERT_AT_ONCE).map((line) => ({
              tenantId: auth.tenantId,
              bankAccountId: account.id,
              statementId: input.id,
              fileRow: line.row,
              lineDay: line.day,
              amountKobo: line.amountKobo,
              narration: line.narration,
              reference: line.reference,
            })),
          );
        await tx
          .update(bankAccounts)
          .set({
            statementLayout: {
              columns: input.columns,
              headings: headingsOf(parseCsv(input.text)[input.columns.headingRow - 1]),
            },
            updatedAt: now,
          })
          .where(eq(bankAccounts.id, account.id));
        await this.audit.record(tx, actorOf(auth), {
          action: 'bank_statement.import',
          entityType: 'bank_statement',
          entityId: input.id,
          before: null,
          after: {
            bankAccount: accountText(account),
            ...days,
            linesInFile: read.lines.length,
            linesAdded: added.length,
            rowsLeftOut: input.leaveOut,
          },
        });
        return this.one(tx, input.id);
      }),
    );
  }

  list(auth: TenantAuth): Promise<BankStatement[]> {
    assertSeesStatements(auth);
    return this.db.withTenant(tenantContext(auth), (tx) => this.read(tx));
  }

  /** A statement imported by mistake, whole. Refused while a line of it is matched, so no match loses its line. */
  reverse(auth: TenantAuth, id: string, reason: string, now = new Date()): Promise<void> {
    assertSeesStatements(auth);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await lockStatements(tx, auth);
      const statement = await this.one(tx, id);
      if (statement.reversal) refuse('ALREADY_REVERSED', 'This statement is already taken back');
      if (statement.matched > 0)
        refuse('LINES_MATCHED', 'Undo the matches of its lines first, then take it back');
      await tx.insert(bankStatementReversals).values({
        tenantId: auth.tenantId,
        statementId: id,
        reason,
        tradingDay: await todayOf(tx, now),
        reversedBy: auth.userId,
        reversedAt: now,
      });
      await this.audit.record(tx, actorOf(auth), {
        action: 'bank_statement.reverse',
        entityType: 'bank_statement',
        entityId: id,
        before: { bankAccount: statement.accountText, linesAdded: statement.linesAdded },
        after: { reason },
      });
    });
  }

  private async account(tx: TenantTx, id: string): Promise<Account> {
    const [account] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, id));
    if (!account) throw new NotFoundException('No such bank account');
    return account;
  }

  /** The file's lines beside what the account has from earlier statements. */
  private async compare(
    tx: TenantTx,
    accountId: string,
    lines: readonly StatementLine[],
  ): Promise<SameLines[]> {
    const days = span(lines);
    if (!days) return [];
    const earlier = await live(tx, accountId);
    const known = new Map<string, number>();
    const stands = new Set(earlier.map((statement) => statement.id));
    const rows = await tx
      .select({
        statementId: bankStatementLines.statementId,
        day: bankStatementLines.lineDay,
        amountKobo: bankStatementLines.amountKobo,
        narration: bankStatementLines.narration,
        reference: bankStatementLines.reference,
      })
      .from(bankStatementLines)
      .where(
        and(
          eq(bankStatementLines.bankAccountId, accountId),
          gte(bankStatementLines.lineDay, days.from),
          lte(bankStatementLines.lineDay, days.to),
        ),
      );
    for (const row of rows) {
      if (!stands.has(row.statementId)) continue;
      const key = statementLineKey(row);
      known.set(key, (known.get(key) ?? 0) + 1);
    }
    return newLines(lines, known, earlier);
  }

  private async one(tx: TenantTx, id: string): Promise<BankStatement> {
    const [statement] = await this.read(tx, id);
    if (!statement) throw new NotFoundException('No such statement');
    return statement;
  }

  private async read(tx: TenantTx, id?: string): Promise<BankStatement[]> {
    const matched = tx
      .select({
        statementId: bankStatementLines.statementId,
        count: sql<number>`count(*)::int`.as('matched_count'),
      })
      .from(bankMatches)
      .innerJoin(bankStatementLines, eq(bankStatementLines.id, bankMatches.lineId))
      .leftJoin(bankMatchUndos, eq(bankMatchUndos.matchId, bankMatches.id))
      .where(isNull(bankMatchUndos.id))
      .groupBy(bankStatementLines.statementId)
      .as('matched');
    const rows = await tx
      .select({
        statement: bankStatements,
        account: bankAccounts,
        reversal: bankStatementReversals,
        matched: matched.count,
      })
      .from(bankStatements)
      .innerJoin(bankAccounts, eq(bankAccounts.id, bankStatements.bankAccountId))
      .leftJoin(bankStatementReversals, eq(bankStatementReversals.statementId, bankStatements.id))
      .leftJoin(matched, eq(matched.statementId, bankStatements.id))
      .where(id ? eq(bankStatements.id, id) : undefined)
      .orderBy(desc(bankStatements.createdAt), desc(bankStatements.id))
      .limit(100);
    const nameOf = await namesOf(
      tx,
      rows.flatMap(({ statement, reversal }) => [
        statement.createdBy,
        ...(reversal ? [reversal.reversedBy] : []),
      ]),
    );
    return rows.map(({ statement, account, reversal, matched: count }) => ({
      id: statement.id,
      accountText: accountText(account),
      fileName: statement.fileName,
      from: statement.fromDay,
      to: statement.toDay,
      linesInFile: statement.linesInFile,
      linesAdded: statement.linesAdded,
      importedBy: nameOf(statement.createdBy),
      importedAt: statement.createdAt.toISOString(),
      matched: count ?? 0,
      reversal: reversal && {
        reason: reversal.reason,
        by: nameOf(reversal.reversedBy),
        at: reversal.reversedAt.toISOString(),
      },
    }));
  }
}

const calendarDay = (now: Date) => tradingDayOf(now, '00:00');

const shownLine = ({ row, day, amountKobo, narration, reference }: StatementLine) => ({
  row,
  day,
  amountKobo: amountKobo.toString(),
  narration,
  reference,
});

function span(lines: readonly StatementLine[]): { from: string; to: string } | null {
  if (lines.length === 0) return null;
  let from = lines[0]!.day;
  let to = from;
  for (const { day } of lines) {
    if (day < from) from = day;
    if (day > to) to = day;
  }
  return { from, to };
}

function layoutOf(
  account: Account,
): { columns: StatementColumns; headings: readonly string[] } | null {
  const layout = account.statementLayout as { columns?: unknown; headings?: unknown } | null;
  const columns = statementColumns.safeParse(layout?.columns);
  if (!columns.success || !Array.isArray(layout?.headings)) return null;
  return { columns: columns.data, headings: layout.headings as string[] };
}

function assertText(text: string): void {
  if (Buffer.byteLength(text) > STATEMENT_MAX_BYTES)
    throw new BadRequestException({
      code: 'FILE_TOO_LARGE',
      message: 'The file is larger than 1.5 MB. Import a shorter period.',
    });
  if (text.includes('\0') || text.startsWith('PK'))
    throw new BadRequestException({
      code: 'NOT_CSV',
      message: 'This is not a CSV file. Open it in Excel and save it as CSV.',
    });
}

function assertNoProblems(read: ReadStatement): void {
  if (read.problems.length > 0)
    throw new BadRequestException({
      code: 'STATEMENT_PROBLEMS',
      message: 'Nothing was imported: some lines cannot be read.',
      problems: read.problems,
    });
}

/** The lines to keep: of each group as many as are new, the file's last ones, as earlier statements had the first. */
function toAdd(
  lines: readonly StatementLine[],
  groups: readonly SameLines[],
  decisions: readonly { row: number; add: number }[],
): StatementLine[] {
  const decided = new Map(decisions.map(({ row, add }) => [row, add]));
  const left = new Map<string, number>();
  for (const group of groups) {
    let { add } = group;
    if (group.unsure) {
      const answer = decided.get(group.row);
      const { least, most } = addableLines(group);
      if (answer === undefined || answer < least || answer > most)
        throw new ConflictException({
          code: 'LINES_UNSURE',
          message:
            'Some lines may be imported already. Look at the file again and say which are new.',
        });
      add = answer;
    }
    left.set(statementLineKey(group.line), add);
  }
  const added: StatementLine[] = [];
  for (const line of [...lines].reverse()) {
    const key = statementLineKey(line);
    const more = left.get(key)!;
    if (more === 0) continue;
    left.set(key, more - 1);
    added.push(line);
  }
  return added.reverse();
}

/** A database error repeats the values it was given, and the server logs it. Here they are customers' names. */
async function quietly<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpException) throw error;
    const cause = (error as { cause?: { code?: unknown } }).cause ?? (error as { code?: unknown });
    const code = typeof cause.code === 'string' ? cause.code : 'none';
    throw new InternalServerErrorException(
      `The statement could not be imported (database code ${code}). Nothing was kept.`,
    );
  }
}
