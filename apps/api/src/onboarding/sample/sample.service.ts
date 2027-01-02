import { randomBytes, randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  and,
  desc,
  devices,
  eq,
  expenseCategories,
  inArray,
  memberships,
  nozzles,
  prices,
  productCategories,
  products,
  pumps,
  roleAssignments,
  sampleRemovals,
  sampleTenants,
  sha256,
  shifts,
  stations,
  suppliers,
  tankCalibrationRows,
  tanks,
  tenants,
  tradingDays,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { addDays, tradingDayBounds, tradingDayOf, type RoleKey } from '@dip-ledger/domain';
import type { OpenSample, SampleState } from '@dip-ledger/contracts';
import { AuditService } from '../../audit/audit.service.js';
import { BankAccountsService } from '../../banking/bank-accounts.service.js';
import { LodgementsService } from '../../banking/lodgements.service.js';
import { StatementsService } from '../../banking/statements.service.js';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { actorOf } from '../../staff/staff-access.js';
import { SyncHandlerRegistry } from '../../sync/sync-handlers.js';
import {
  CHART_MM,
  SAMPLE_DAYS,
  SAMPLE_ITEMS,
  SAMPLE_PRICES,
  SAMPLE_PUMPS,
  SAMPLE_STARTING_METER,
  SAMPLE_STATION,
  SAMPLE_TANKS,
  sampleWeek,
  type SampleWeek,
  type SampleWorld,
} from './sample-week.js';

const SAMPLE_NAME = 'Sample business';
const DAY = 86_400_000;
/** Loading takes seconds. */
const UNFINISHED_MS = 10 * 60_000;
/** The whole week is there before anybody is told of it; a phone would take longer than this to send it. */
const PEOPLE = [
  { key: 'manager', name: 'Tunde Bakare', staffNumber: '0002', role: 'station_manager' },
  { key: 'morning', name: 'Musa Ibrahim', staffNumber: '0003', role: 'pump_attendant' },
  { key: 'evening', name: 'Halima Sani', staffNumber: '0004', role: 'pump_attendant' },
  { key: 'cashier', name: 'Kemi Adebayo', staffNumber: '0005', role: 'mart_cashier' },
  { key: 'accountant', name: 'Ngozi Eze', staffNumber: '0006', role: 'accountant' },
] as const satisfies readonly { key: string; name: string; staffNumber: string; role: RoleKey }[];
type PersonKey = (typeof PEOPLE)[number]['key'];

interface Made {
  world: SampleWorld;
  deviceId: string;
  people: Record<PersonKey, { userId: string; membershipId: string }>;
}

/** ONB-05 (ADR 0034): a business made of sample data, for its owner to look at, and its removal. */
@Injectable()
export class SampleService {
  private readonly logger = new Logger(SampleService.name);

  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
    private readonly accounts: BankAccountsService,
    private readonly lodgements: LodgementsService,
    private readonly statements: StatementsService,
  ) {}

  /** The caller's sample, asked from their own business or from inside it. */
  async state(auth: TenantAuth): Promise<SampleState> {
    assertOwner(auth);
    const found = await this.db.withUser(auth.userId, async (tx) => {
      const [removal] = await tx
        .select({ id: sampleRemovals.sampleId })
        .from(sampleRemovals)
        .where(eq(sampleRemovals.ownerUserId, auth.userId));
      return removal ? 'busy' : await this.mark(tx, auth.userId);
    });
    if (found === 'busy') return { state: 'busy' };
    if (!found) return { state: 'none' };
    const { tenantId } = found;
    const [last] = await this.db.withTenant({ tenantId, userId: auth.userId }, (tx) =>
      tx.select({ day: shifts.tradingDay }).from(shifts).orderBy(desc(shifts.tradingDay)).limit(1),
    );
    return { state: 'ready', tenantId, lastDay: last!.day };
  }

  /** Makes the business and its week. What it returns can be opened at once. */
  async load(auth: TenantAuth, now = new Date()): Promise<OpenSample> {
    assertOwner(auth);
    const before = await this.state(auth);
    if (before.state === 'busy')
      throw new ConflictException({
        code: 'SAMPLE_BUSY',
        message: 'Your sample data is being made or removed. Try again in a minute.',
      });
    if (before.state === 'ready') throw alreadyThere();
    const tenantId = randomUUID();
    const made = await this.db
      .withTenant({ tenantId, userId: auth.userId }, (tx) => this.make(tx, tenantId, auth, now))
      .catch((error: unknown) => {
        // Two clicks at once: the owner has one sample at a time.
        if (isTaken(error)) throw alreadyThere();
        throw error;
      });
    try {
      const week = sampleWeek(made.world);
      await this.record(tenantId, made, week);
      await this.bank(tenantId, made, week, now);
    } catch (error) {
      this.logger.error(`The sample data could not be made: ${String(error)}`);
      await this.db.withUser(auth.userId, (tx) =>
        tx
          .update(sampleRemovals)
          .set({ nextAt: new Date() })
          .where(eq(sampleRemovals.sampleId, tenantId)),
      );
      throw new ServiceUnavailableException({
        code: 'SAMPLE_NOT_MADE',
        message: 'The sample data could not be made. Nothing of yours has changed. Try again.',
      });
    }
    await this.db.withTenant({ tenantId: auth.tenantId, userId: auth.userId }, async (tx) => {
      // It is whole: make() had already asked for its removal.
      await tx.delete(sampleRemovals).where(eq(sampleRemovals.sampleId, tenantId));
      await this.audit.record(tx, actorOf(auth), {
        action: 'sample.load',
        entityType: 'sample',
        entityId: tenantId,
      });
    });
    return { tenantId, lastDay: made.world.days.at(-1)! };
  }

  /** From the real business or from inside the sample. The worker erases it; this only asks, once. */
  async remove(auth: TenantAuth): Promise<{ tenantId: string }> {
    assertOwner(auth);
    const mark = await this.db.withUser(auth.userId, (tx) => this.mark(tx, auth.userId));
    if (!mark)
      throw new NotFoundException({ code: 'NO_SAMPLE', message: 'There is no sample data.' });
    await this.db.withTenant({ tenantId: mark.realTenantId, userId: auth.userId }, async (tx) => {
      const asked = await this.ask(tx, mark.tenantId, auth.userId);
      if (asked)
        await this.audit.record(
          tx,
          { ...actorOf(auth), tenantId: mark.realTenantId },
          { action: 'sample.remove', entityType: 'sample', entityId: mark.tenantId },
        );
    });
    return { tenantId: mark.realTenantId };
  }

  private async mark(tx: TenantTx, ownerUserId: string) {
    const [mark] = await tx
      .select({ tenantId: sampleTenants.tenantId, realTenantId: sampleTenants.realTenantId })
      .from(sampleTenants)
      .where(eq(sampleTenants.ownerUserId, ownerUserId));
    return mark;
  }

  private async ask(tx: TenantTx, sampleId: string, ownerUserId: string): Promise<boolean> {
    const asked = await tx
      .insert(sampleRemovals)
      .values({ sampleId, ownerUserId })
      .onConflictDoNothing()
      .returning({ id: sampleRemovals.sampleId });
    return asked.length > 0;
  }

  /** The business, its station, its staff and its catalogue, as if set up a month ago. No subscription, no first steps. */
  private async make(tx: TenantTx, tenantId: string, auth: TenantAuth, now: Date): Promise<Made> {
    // The fuel products and the expense categories come with the row, from the tenants triggers.
    const [tenant] = await tx
      .insert(tenants)
      .values({ id: tenantId, name: SAMPLE_NAME, plannedStations: 1 })
      .returning({ dayStart: tradingDays });
    await tx
      .insert(sampleTenants)
      .values({ tenantId, ownerUserId: auth.userId, realTenantId: auth.tenantId });
    // Should the server stop half way, the worker takes away what there is. load() takes this back at its end.
    await tx.insert(sampleRemovals).values({
      sampleId: tenantId,
      ownerUserId: auth.userId,
      nextAt: new Date(Date.now() + UNFINISHED_MS),
    });
    const today = tradingDayOf(now, tenant!.dayStart);
    const days = Array.from({ length: SAMPLE_DAYS }, (_, i) => addDays(today, i - SAMPLE_DAYS));
    const since = new Date(tradingDayBounds(days[0]!, tenant!.dayStart).from.getTime() - 30 * DAY);

    const [station] = await tx
      .insert(stations)
      .values({ tenantId, ...SAMPLE_STATION, recordingMode: 'totals', createdAt: since })
      .returning({ id: stations.id });
    const stationId = station!.id;

    const join = async (userId: string, staffNumber: string, role: RoleKey, at: string | null) => {
      const [membership] = await tx
        .insert(memberships)
        .values({ tenantId, userId, staffNumber, createdAt: since })
        .returning({ id: memberships.id });
      await tx.insert(roleAssignments).values({
        tenantId,
        membershipId: membership!.id,
        role,
        stationId: at,
        createdAt: since,
      });
      return { userId, membershipId: membership!.id };
    };
    await join(auth.userId, '0001', 'owner', null);
    const people = {} as Made['people'];
    for (const { key, name, staffNumber, role } of PEOPLE) {
      const userId = randomUUID();
      // The address says whose they are: the database deletes them with the sample by it. Nobody can sign in with it.
      await tx
        .insert(users)
        .values({ id: userId, name, email: `${userId}@${tenantId}.sample.invalid` });
      people[key] = await join(userId, staffNumber, role, role === 'accountant' ? null : stationId);
    }

    // The phone its records came from. Removed, so that nothing can ever sign in or send as it.
    const [device] = await tx
      .insert(devices)
      .values({
        tenantId,
        stationId,
        name: 'Sample phone',
        secretHash: sha256(randomBytes(32).toString('hex')),
        createdAt: since,
        revokedAt: now,
      })
      .returning({ id: devices.id, code: devices.code });

    const fuels = await tx
      .select({ id: products.id, preset: products.presetKey })
      .from(products)
      .where(inArray(products.presetKey, ['PMS', 'AGO']));
    const fuel = (preset: string) => fuels.find((each) => each.preset === preset)!.id;
    const tankIds = {} as Record<'PMS' | 'AGO', string>;
    for (const { preset, name, capacityMilli } of SAMPLE_TANKS) {
      const [tank] = await tx
        .insert(tanks)
        .values({
          tenantId,
          stationId,
          productId: fuel(preset),
          name,
          capacityMilli,
          lowLevelPercent: 10,
          deadStockMilli: 500_000n,
        })
        .returning({ id: tanks.id });
      tankIds[preset] = tank!.id;
      await tx.insert(tankCalibrationRows).values(
        Array.from({ length: 26 }, (_, step) => ({
          tenantId,
          stationId,
          tankId: tank!.id,
          dipMm: step * 100,
          volumeMilli: (capacityMilli * BigInt(step * 100)) / CHART_MM,
        })),
      );
    }
    const nozzleIds: string[] = [];
    for (const pump of SAMPLE_PUMPS) {
      const [row] = await tx
        .insert(pumps)
        .values({ tenantId, stationId, name: pump.name })
        .returning({ id: pumps.id });
      for (const [i, preset] of pump.nozzles.entries()) {
        const [nozzle] = await tx
          .insert(nozzles)
          .values({
            tenantId,
            stationId,
            pumpId: row!.id,
            tankId: tankIds[preset],
            name: 'AB'[i]!,
            startingMeter: (SAMPLE_STARTING_METER / 1000n).toString(),
            meterReading: (SAMPLE_STARTING_METER / 1000n).toString(),
          })
          .returning({ id: nozzles.id });
        nozzleIds.push(nozzle!.id);
      }
    }

    const names = [...new Set(SAMPLE_ITEMS.map(({ category }) => category))];
    const categories = await tx
      .insert(productCategories)
      .values(names.map((name) => ({ tenantId, name })))
      .returning({ id: productCategories.id, name: productCategories.name });
    const items: string[] = [];
    for (const item of SAMPLE_ITEMS) {
      const [product] = await tx
        .insert(products)
        .values({
          tenantId,
          kind: 'mart',
          name: item.name,
          unit: 'piece',
          categoryId: categories.find(({ name }) => name === item.category)!.id,
          vatStatus: 'standard',
        })
        .returning({ id: products.id });
      items.push(product!.id);
    }
    await tx.insert(prices).values(
      [
        { productId: fuel('PMS'), priceKobo: SAMPLE_PRICES.PMS },
        { productId: fuel('AGO'), priceKobo: SAMPLE_PRICES.AGO },
        ...SAMPLE_ITEMS.map((item, i) => ({
          productId: items[i]!,
          priceKobo: BigInt(item.price) * 100n,
        })),
      ].map((price) => ({ tenantId, effectiveAt: since, setBy: auth.userId, ...price })),
    );
    const madeSuppliers = await tx
      .insert(suppliers)
      .values(
        ['Sample Drinks Ltd', 'Sample Goods Ltd'].map((name) => ({
          tenantId,
          name,
          paymentTermsDays: 14,
          createdBy: people.manager.userId,
        })),
      )
      .returning({ id: suppliers.id });
    const spent = await tx
      .select({ id: expenseCategories.id, key: expenseCategories.presetKey })
      .from(expenseCategories)
      .where(
        and(
          eq(expenseCategories.tenantId, tenantId),
          inArray(expenseCategories.presetKey, ['generator_diesel', 'cleaning', 'repairs']),
        ),
      );
    return {
      deviceId: device!.id,
      people,
      world: {
        stationId,
        days,
        dayStart: tenant!.dayStart,
        deviceCode: device!.code!,
        products: { PMS: fuel('PMS'), AGO: fuel('AGO') },
        tanks: tankIds,
        nozzles: nozzleIds,
        items,
        suppliers: { drinks: madeSuppliers[0]!.id, goods: madeSuppliers[1]!.id },
        categories: Object.fromEntries(
          spent.map(({ key, id }) => [key, id]),
        ) as SampleWorld['categories'],
        people: {
          manager: people.manager.userId,
          morning: people.morning.userId,
          evening: people.evening.userId,
          cashier: people.cashier.userId,
        },
      },
    };
  }

  /** The week's records through the handlers that take a phone's uploads, all or none. */
  private async record(tenantId: string, made: Made, { records }: SampleWeek): Promise<void> {
    await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      for (const { table, id, by, at, data } of records) {
        const userId = made.people[by].userId;
        await this.handlers.get(table)!.apply(
          tx,
          {
            opId: id,
            op: 'PUT',
            table,
            id,
            data,
            createdAt: at.toISOString(),
            createdBy: userId,
          },
          {
            tenantId,
            deviceId: made.deviceId,
            stationId: made.world.stationId,
            userId,
            assignments: [
              {
                role: PEOPLE.find(({ key }) => key === by)!.role,
                stationId: made.world.stationId,
              },
            ],
            uploadedBy: userId,
            deviceAt: at,
          },
        );
      }
    });
  }

  /** RPT-09: the cash taken to the bank the morning after, and the bank's own statement of the transfers. */
  private async bank(
    tenantId: string,
    made: Made,
    { money }: SampleWeek,
    now: Date,
  ): Promise<void> {
    const auth: TenantAuth = {
      tenantId,
      ...made.people.accountant,
      assignments: [{ role: 'accountant', stationId: null }],
      deviceId: null,
      sessionId: '',
      sessionToken: '',
    };
    const account = await this.accounts.add(auth, {
      bankName: 'Sample Bank',
      name: 'Main account',
      lastDigits: '0123',
    });
    const lines: string[] = [];
    // Last night's shift still waits, and the day before is for the owner to lodge.
    for (const [index, { day, cashKobo, transfersKobo }] of money.slice(0, -2).entries()) {
      const lodgedOn = addDays(day, 1);
      // One day less went in than there was.
      const amountKobo = index === 3 ? cashKobo - 10_000_00n : cashKobo;
      const reference = `SMP-TLR-${index + 1}`;
      await this.lodgements.record(
        auth,
        {
          id: randomUUID(),
          stationId: made.world.stationId,
          bankAccountId: account.id,
          amountKobo,
          reference,
          lodgedOn,
          tradingDays: [day],
          note: null,
        },
        new Date(tradingDayBounds(lodgedOn, made.world.dayStart).from.getTime() + 4 * 3_600_000),
      );
      for (const [n, kobo] of transfersKobo.entries())
        lines.push(`${day},POS TRANSFERS,SMP-POS-${index + 1}${n + 1},,${csvNaira(kobo)}`);
      lines.push(`${lodgedOn},CASH DEPOSIT,${reference},,${csvNaira(amountKobo)}`);
    }
    await this.statements.import(
      auth,
      {
        id: randomUUID(),
        bankAccountId: account.id,
        fileName: 'sample-statement.csv',
        text: `Date,Narration,Reference,Debit,Credit\n${lines.join('\n')}\n`,
        columns: {
          headingRow: 1,
          date: 0,
          amount: null,
          debit: 3,
          credit: 4,
          narration: 1,
          reference: 2,
        },
        leaveOut: [],
        decisions: [],
      },
      now,
    );
  }
}

const csvNaira = (kobo: bigint) => `${kobo / 100n}.${(kobo % 100n).toString().padStart(2, '0')}`;

function assertOwner(auth: TenantAuth): void {
  if (auth.support || !auth.assignments.some(({ role }) => role === 'owner'))
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      message: 'Only the owner can load or remove sample data.',
    });
}

const alreadyThere = () =>
  new ConflictException({
    code: 'SAMPLE_THERE',
    message: 'You have sample data already. Open it, or remove it first.',
  });

function isTaken(error: unknown): boolean {
  for (let each = error; each instanceof Error; each = each.cause)
    if ((each as { constraint?: string }).constraint === 'sample_tenants_owner_user_id_unique')
      return true;
  return false;
}
