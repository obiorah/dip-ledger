import { randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  meterResets,
  nozzles,
  products,
  pumps,
  shiftNozzles,
  stations,
  tankCalibrationRows,
  tanks,
  users,
  type SQL,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { calibrationProblems, effectiveGrant, stationsWithPermission } from '@dip-ledger/domain';
import type {
  createNozzleInput,
  createPumpInput,
  createStationInput,
  createTankInput,
  meterResetInput,
  pumpServiceInput,
  setCalibrationInput,
  updateNozzleInput,
  updatePumpInput,
  updateStationInput,
  updateTankInput,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { StorageService } from '../storage/storage.service.js';
import { assertImageArrived, IMAGE_ENDINGS } from '../storage/image-type.js';
import { PumpServiceService } from './pump-service.service.js';
import {
  archiving,
  assertActiveStation,
  assertInScope,
  assertMaySetUp,
  changes,
  maySetUp,
  plain,
  refuse,
  withClearConflicts,
} from './setup-access.js';

type Out<S extends { _output: unknown }> = S['_output'];

const NAME_TAKEN = {
  stations_tenant_id_code_key: 'Another station already has this code.',
  tanks_tenant_id_station_id_name_key: 'This station already has a tank with this name.',
  pumps_tenant_id_station_id_name_key: 'This station already has a pump with this name.',
  nozzles_tenant_id_pump_id_name_key: 'This pump already has a nozzle with this name.',
};

/** SET-01, SET-03 to SET-06, SET-14: stations with their tanks, pumps and nozzles. */
@Injectable()
export class StationSetupService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly storage: StorageService,
    private readonly pumpService: PumpServiceService,
  ) {}

  /** Every station the caller may look at, archived ones included (SET-14). */
  async list(auth: TenantAuth) {
    const where = stationsWithPermission(auth.assignments, 'station.setup');
    const rows = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select()
        .from(stations)
        .where(where === 'all' ? undefined : inArray(stations.id, where))
        .orderBy(asc(stations.name)),
    );
    return { stations: rows.map(stationView), mayEdit: maySetUp(auth, null) };
  }

  async get(auth: TenantAuth, stationId: string) {
    assertInScope(auth, 'station.setup', stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const station = await findStation(tx, stationId);
      const tankRows = await tx
        .select({ tank: tanks, productName: products.name, unit: products.unit })
        .from(tanks)
        .innerJoin(products, eq(products.id, tanks.productId))
        .where(eq(tanks.stationId, stationId))
        .orderBy(asc(tanks.name));
      const chart = await tx
        .select()
        .from(tankCalibrationRows)
        .where(eq(tankCalibrationRows.stationId, stationId))
        .orderBy(asc(tankCalibrationRows.dipMm));
      const pumpRows = await tx
        .select()
        .from(pumps)
        .where(eq(pumps.stationId, stationId))
        .orderBy(asc(pumps.name));
      const nozzleRows = await tx
        .select()
        .from(nozzles)
        .where(eq(nozzles.stationId, stationId))
        .orderBy(asc(nozzles.name));
      return plain({
        station: stationView(station),
        mayEdit: maySetUp(auth, stationId),
        maySetPumpService: effectiveGrant(auth.assignments, 'pump.service.set', stationId) !== null,
        tanks: tankRows.map(({ tank, productName, unit }) => ({
          ...tankView(tank),
          productName,
          unit,
          calibration: chart
            .filter((row) => row.tankId === tank.id)
            .map(({ dipMm, volumeMilli }) => ({ dipMm, volumeMilli })),
        })),
        pumps: pumpRows.map((pump) => ({
          ...pumpView(pump),
          outOfServiceAt: pump.outOfServiceAt,
          outOfServiceReason: pump.outOfServiceReason,
          nozzles: nozzleRows
            .filter((nozzle) => nozzle.pumpId === pump.id)
            .map((nozzle) => ({
              id: nozzle.id,
              ...nozzleView(nozzle),
              startingMeter: nozzle.startingMeter,
              meterReading: nozzle.meterReading,
            })),
        })),
      });
    });
  }

  create(auth: TenantAuth, input: Out<typeof createStationInput>) {
    assertMaySetUp(auth, null);
    return this.change(auth, async (tx) => {
      await this.entitlements.assertWithinLimit(tx, 'stations');
      const [station] = await tx
        .insert(stations)
        .values({ tenantId: auth.tenantId, ...stationColumns(input) })
        .returning();
      await this.created(tx, auth, 'station', station!.id, station!.id, stationView(station!));
      return { id: station!.id };
    });
  }

  update(auth: TenantAuth, stationId: string, input: Out<typeof updateStationInput>) {
    assertInScope(auth, 'station.setup', stationId);
    assertMaySetUp(auth, stationId);
    return this.change(auth, async (tx) => {
      const before = await findStation(tx, stationId);
      // Archiving frees the plan's allowance, so putting a station back uses it again (BR-SUB-04).
      if (input.archived === false && before.archivedAt)
        await this.entitlements.assertWithinLimit(tx, 'stations');
      const [after] = await tx
        .update(stations)
        .set({ ...stationColumns(input), ...archiving(input.archived, before.archivedAt) })
        .where(eq(stations.id, stationId))
        .returning();
      await this.updated(
        tx,
        auth,
        'station',
        stationId,
        stationId,
        stationView(before),
        stationView(after!),
      );
    });
  }

  createTank(auth: TenantAuth, stationId: string, input: Out<typeof createTankInput>) {
    assertInScope(auth, 'station.setup', stationId);
    assertMaySetUp(auth, stationId);
    return this.change(auth, async (tx) => {
      await assertActiveStation(tx, stationId);
      await activeFuelProduct(tx, input.productId);
      const { lowLevel, ...rest } = input;
      checkTank({ ...rest, ...lowLevelColumns(lowLevel) });
      const [tank] = await tx
        .insert(tanks)
        .values({ tenantId: auth.tenantId, stationId, ...rest, ...lowLevelColumns(lowLevel) })
        .returning();
      await this.created(tx, auth, 'tank', tank!.id, stationId, tankView(tank!));
      return { id: tank!.id };
    });
  }

  updateTank(auth: TenantAuth, tankId: string, input: Out<typeof updateTankInput>) {
    return this.change(auth, async (tx) => {
      const [before] = await tx.select().from(tanks).where(eq(tanks.id, tankId)).for('update');
      if (!before) throw new NotFoundException('No such tank');
      assertInScope(auth, 'station.setup', before.stationId);
      assertMaySetUp(auth, before.stationId);
      if (input.archived === true && !before.archivedAt) {
        const drawing = await tx
          .select({ pump: pumps.name, nozzle: nozzles.name })
          .from(nozzles)
          .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
          .where(
            and(eq(nozzles.tankId, tankId), isNull(nozzles.archivedAt), isNull(pumps.archivedAt)),
          );
        if (drawing.length > 0)
          refuse(
            'IN_USE',
            `Nozzles still draw from this tank: ${drawing.map((n) => `${n.pump} ${n.nozzle}`).join(', ')}. Move or archive them first.`,
          );
      }
      if (input.archived === false) await activeFuelProduct(tx, before.productId);
      const { lowLevel, archived, ...rest } = input;
      const set = {
        ...rest,
        ...(lowLevel === undefined ? {} : lowLevelColumns(lowLevel)),
        ...archiving(archived, before.archivedAt),
      };
      checkTank({ ...before, ...defined(set) });
      const [after] = await tx.update(tanks).set(set).where(eq(tanks.id, tankId)).returning();
      await this.updated(
        tx,
        auth,
        'tank',
        tankId,
        before.stationId,
        tankView(before),
        tankView(after!),
      );
    });
  }

  /** SET-03: replaces the chart. The old one stays in the audit entry. */
  setCalibration(auth: TenantAuth, tankId: string, input: Out<typeof setCalibrationInput>) {
    return this.change(auth, async (tx) => {
      const [tank] = await tx.select().from(tanks).where(eq(tanks.id, tankId)).for('update');
      if (!tank) throw new NotFoundException('No such tank');
      assertInScope(auth, 'station.setup', tank.stationId);
      assertMaySetUp(auth, tank.stationId);
      const problems = calibrationProblems(input.rows);
      if (problems.length > 0)
        throw new BadRequestException({
          code: 'INVALID_CHART',
          message: 'The calibration chart has errors. Nothing was saved.',
          problems,
        });
      const before = await tx
        .delete(tankCalibrationRows)
        .where(eq(tankCalibrationRows.tankId, tankId))
        .returning();
      await tx.insert(tankCalibrationRows).values(
        input.rows.map((row) => ({
          tenantId: auth.tenantId,
          stationId: tank.stationId,
          tankId,
          ...row,
        })),
      );
      await this.audit.record(tx, actorOf(auth), {
        action: 'tank.calibration',
        entityType: 'tank',
        entityId: tankId,
        stationId: tank.stationId,
        before: plain(
          before
            .sort((a, b) => a.dipMm - b.dipMm)
            .map(({ dipMm, volumeMilli }) => ({ dipMm, volumeMilli })),
        ),
        after: plain(input.rows),
      });
    });
  }

  createPump(auth: TenantAuth, stationId: string, input: Out<typeof createPumpInput>) {
    assertInScope(auth, 'station.setup', stationId);
    assertMaySetUp(auth, stationId);
    return this.change(auth, async (tx) => {
      await assertActiveStation(tx, stationId);
      const [pump] = await tx
        .insert(pumps)
        .values({ tenantId: auth.tenantId, stationId, name: input.name })
        .returning();
      await this.created(tx, auth, 'pump', pump!.id, stationId, pumpView(pump!));
      for (const nozzle of input.nozzles) await this.insertNozzle(tx, auth, pump!, nozzle);
      return { id: pump!.id };
    });
  }

  updatePump(auth: TenantAuth, pumpId: string, input: Out<typeof updatePumpInput>) {
    return this.change(auth, async (tx) => {
      const before = await this.editablePump(tx, auth, pumpId);
      if (input.archived === true && !before.archivedAt)
        await assertNotInShift(tx, eq(nozzles.pumpId, pumpId));
      if (input.archived === false && before.archivedAt) {
        const dry = await tx
          .select({ name: nozzles.name })
          .from(nozzles)
          .innerJoin(tanks, eq(tanks.id, nozzles.tankId))
          .where(
            and(
              eq(nozzles.pumpId, pumpId),
              isNull(nozzles.archivedAt),
              isNotNull(tanks.archivedAt),
            ),
          );
        if (dry.length > 0)
          refuse(
            'TANK_ARCHIVED',
            `The tank of ${dry.map((n) => n.name).join(', ')} is archived. Put the tank back first.`,
          );
      }
      const [after] = await tx
        .update(pumps)
        .set({ name: input.name, ...archiving(input.archived, before.archivedAt) })
        .where(eq(pumps.id, pumpId))
        .returning();
      await this.updated(
        tx,
        auth,
        'pump',
        pumpId,
        before.stationId,
        pumpView(before),
        pumpView(after!),
      );
    });
  }

  /** SET-06, SET-S4. */
  setPumpService(auth: TenantAuth, pumpId: string, input: Out<typeof pumpServiceInput>) {
    return this.change(auth, async (tx) => {
      const [pump] = await tx.select().from(pumps).where(eq(pumps.id, pumpId));
      if (!pump) throw new NotFoundException('No such pump');
      assertInScope(auth, 'pump.service.set', pump.stationId);
      await this.pumpService.record(tx, actorOf(auth), { ...input, pumpId, at: new Date() });
    });
  }

  addNozzle(auth: TenantAuth, pumpId: string, input: Out<typeof createNozzleInput>) {
    return this.change(auth, async (tx) => {
      const pump = await this.editablePump(tx, auth, pumpId);
      if (pump.archivedAt) refuse('ARCHIVED', 'This pump is archived. Put it back first.');
      return this.insertNozzle(tx, auth, pump, input);
    });
  }

  updateNozzle(auth: TenantAuth, nozzleId: string, input: Out<typeof updateNozzleInput>) {
    return this.change(auth, async (tx) => {
      const before = await this.editableNozzle(tx, auth, nozzleId);
      const moves = input.tankId !== undefined && input.tankId !== before.tankId;
      if (moves || (input.archived === true && !before.archivedAt))
        await assertNotInShift(tx, eq(nozzles.id, nozzleId));
      if (input.tankId !== undefined || input.archived === false)
        await activeTank(tx, before.stationId, input.tankId ?? before.tankId);
      if (input.archived === true && !before.archivedAt) {
        const others = await tx
          .select({ id: nozzles.id })
          .from(nozzles)
          .where(and(eq(nozzles.pumpId, before.pumpId), isNull(nozzles.archivedAt)));
        if (others.length === 1)
          refuse('LAST_NOZZLE', 'A pump needs at least one nozzle. Archive the pump instead.');
      }
      const [after] = await tx
        .update(nozzles)
        .set({
          name: input.name,
          tankId: input.tankId,
          ...archiving(input.archived, before.archivedAt),
        })
        .where(eq(nozzles.id, nozzleId))
        .returning();
      await this.updated(
        tx,
        auth,
        'nozzle',
        nozzleId,
        before.stationId,
        nozzleView(before),
        nozzleView(after!),
      );
    });
  }

  /** SET-05: the only way to change a meter once it has its starting reading. */
  async resetMeter(auth: TenantAuth, nozzleId: string, input: Out<typeof meterResetInput>) {
    if (input.photoKey) await assertImageArrived(this.storage, auth.tenantId, input.photoKey);
    return this.change(auth, async (tx) => {
      const nozzle = await this.editableNozzle(tx, auth, nozzleId);
      const [reset] = await tx
        .insert(meterResets)
        .values({
          tenantId: auth.tenantId,
          stationId: nozzle.stationId,
          nozzleId,
          oldReading: nozzle.meterReading,
          ...input,
          createdBy: auth.userId,
        })
        .returning()
        .catch((error: { cause?: { constraint?: string } }) => {
          if (error.cause?.constraint === 'meter_resets_check')
            throw new BadRequestException({
              code: 'FINAL_READING_TOO_LOW',
              message: `The old meter's final reading can't be below its last reading, ${nozzle.meterReading}.`,
            });
          throw error;
        });
      await tx
        .update(nozzles)
        .set({ meterReading: reset!.newStart })
        .where(eq(nozzles.id, nozzleId));
      await this.audit.record(tx, actorOf(auth), {
        action: 'nozzle.meter_reset',
        entityType: 'nozzle',
        entityId: nozzleId,
        stationId: nozzle.stationId,
        before: { meterReading: nozzle.meterReading },
        after: {
          resetId: reset!.id,
          oldFinal: reset!.oldFinal,
          newStart: reset!.newStart,
          photoKey: reset!.photoKey,
        },
        reason: input.reason,
      });
      return { id: reset!.id };
    });
  }

  async meterResets(auth: TenantAuth, nozzleId: string) {
    const rows = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [nozzle] = await tx.select().from(nozzles).where(eq(nozzles.id, nozzleId));
      if (!nozzle) throw new NotFoundException('No such nozzle');
      assertInScope(auth, 'station.setup', nozzle.stationId);
      return tx
        .select({ reset: meterResets, by: users.name })
        .from(meterResets)
        .leftJoin(users, eq(users.id, meterResets.createdBy))
        .where(eq(meterResets.nozzleId, nozzleId))
        .orderBy(desc(meterResets.createdAt));
    });
    return Promise.all(
      rows.map(async ({ reset, by }) => ({
        id: reset.id,
        oldReading: reset.oldReading,
        oldFinal: reset.oldFinal,
        newStart: reset.newStart,
        reason: reset.reason,
        by,
        at: reset.createdAt,
        photoUrl: reset.photoKey
          ? await this.storage.presignGet(auth.tenantId, reset.photoKey)
          : null,
      })),
    );
  }

  /** Step 1 of a meter photo: a short-lived URL the browser uploads to; its key goes with the reset. */
  async meterPhotoUpload(auth: TenantAuth, contentType: keyof typeof IMAGE_ENDINGS) {
    const key = `meter-resets/${randomUUID()}.${IMAGE_ENDINGS[contentType]}`;
    return { key, uploadUrl: await this.storage.presignPut(auth.tenantId, key, contentType) };
  }

  private async insertNozzle(
    tx: TenantTx,
    auth: TenantAuth,
    pump: typeof pumps.$inferSelect,
    input: Out<typeof createNozzleInput>,
  ) {
    await activeTank(tx, pump.stationId, input.tankId);
    const [nozzle] = await tx
      .insert(nozzles)
      .values({
        tenantId: auth.tenantId,
        stationId: pump.stationId,
        pumpId: pump.id,
        ...input,
        meterReading: input.startingMeter,
      })
      .returning();
    await this.created(tx, auth, 'nozzle', nozzle!.id, pump.stationId, {
      ...nozzleView(nozzle!),
      pumpId: pump.id,
      startingMeter: nozzle!.startingMeter,
    });
    return { id: nozzle!.id };
  }

  private async editablePump(tx: TenantTx, auth: TenantAuth, pumpId: string) {
    const [pump] = await tx.select().from(pumps).where(eq(pumps.id, pumpId)).for('update');
    if (!pump) throw new NotFoundException('No such pump');
    assertInScope(auth, 'station.setup', pump.stationId);
    assertMaySetUp(auth, pump.stationId);
    return pump;
  }

  private async editableNozzle(tx: TenantTx, auth: TenantAuth, nozzleId: string) {
    const [nozzle] = await tx.select().from(nozzles).where(eq(nozzles.id, nozzleId)).for('update');
    if (!nozzle) throw new NotFoundException('No such nozzle');
    assertInScope(auth, 'station.setup', nozzle.stationId);
    assertMaySetUp(auth, nozzle.stationId);
    return nozzle;
  }

  private change<T>(auth: TenantAuth, run: (tx: TenantTx) => Promise<T>): Promise<T> {
    return withClearConflicts(NAME_TAKEN, () => this.db.withTenant(tenantContext(auth), run));
  }

  private created(
    tx: TenantTx,
    auth: TenantAuth,
    entityType: string,
    entityId: string,
    stationId: string,
    after: unknown,
  ) {
    return this.audit.record(tx, actorOf(auth), {
      action: `${entityType}.create`,
      entityType,
      entityId,
      stationId,
      after: plain(after),
    });
  }

  private async updated(
    tx: TenantTx,
    auth: TenantAuth,
    entityType: string,
    entityId: string,
    stationId: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ) {
    const changed = changes(before, after);
    if (!changed) return;
    await this.audit.record(tx, actorOf(auth), {
      action: `${entityType}.update`,
      entityType,
      entityId,
      stationId,
      ...changed,
    });
  }
}

async function findStation(tx: TenantTx, stationId: string) {
  const [station] = await tx.select().from(stations).where(eq(stations.id, stationId));
  if (!station) throw new NotFoundException('No such station');
  return station;
}

async function activeFuelProduct(tx: TenantTx, productId: string) {
  const [product] = await tx
    .select({ archivedAt: products.archivedAt })
    .from(products)
    .where(and(eq(products.id, productId), eq(products.kind, 'fuel')));
  if (!product) throw new NotFoundException('No such fuel product');
  if (product.archivedAt)
    refuse('PRODUCT_INACTIVE', 'This product is not active. Activate it first.');
}

async function activeTank(tx: TenantTx, stationId: string, tankId: string) {
  const [tank] = await tx
    .select({ archivedAt: tanks.archivedAt })
    .from(tanks)
    .where(and(eq(tanks.id, tankId), eq(tanks.stationId, stationId)));
  if (!tank) throw new NotFoundException('No such tank at this station');
  if (tank.archivedAt) refuse('TANK_ARCHIVED', 'This tank is archived. Put it back first.');
}

function checkTank(tank: {
  capacityMilli: bigint;
  deadStockMilli: bigint;
  lowLevelMilli: bigint | null;
}) {
  if (tank.deadStockMilli >= tank.capacityMilli)
    throw new BadRequestException({
      code: 'INVALID_TANK',
      message: 'Dead stock must be less than the capacity.',
    });
  if (tank.lowLevelMilli !== null && tank.lowLevelMilli > tank.capacityMilli)
    throw new BadRequestException({
      code: 'INVALID_TANK',
      message: "The low-level alert can't be more than the capacity.",
    });
}

const lowLevelColumns = (level: { milli: bigint } | { percent: number } | null) => ({
  lowLevelMilli: level && 'milli' in level ? level.milli : null,
  lowLevelPercent: level && 'percent' in level ? level.percent : null,
});

function stationColumns<
  T extends { gps?: { latitude: string; longitude: string } | null; archived?: boolean },
>(input: T) {
  const { gps, ...rest } = input;
  delete rest.archived;
  return {
    ...rest,
    ...(gps === undefined
      ? {}
      : { latitude: gps?.latitude ?? null, longitude: gps?.longitude ?? null }),
  };
}

/**
 * SET-04: a nozzle keeps its tank, and stays in use, while a shift has it. The caller has locked the
 * nozzle or its pump, which opening a shift locks too, so the two can't cross.
 */
async function assertNotInShift(tx: TenantTx, where: SQL) {
  const held = await tx
    .select({ pump: pumps.name, nozzle: nozzles.name })
    .from(shiftNozzles)
    .innerJoin(nozzles, eq(nozzles.id, shiftNozzles.nozzleId))
    .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
    .where(and(where, isNull(shiftNozzles.releasedAt)));
  if (held.length > 0)
    refuse(
      'IN_OPEN_SHIFT',
      `${held.map((n) => `${n.pump} ${n.nozzle}`).join(', ')} is in an open shift. Close the shift first.`,
    );
}

const defined = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

const stationView = (row: typeof stations.$inferSelect) => ({
  id: row.id,
  name: row.name,
  code: row.code,
  address: row.address,
  state: row.state,
  lga: row.lga,
  gps: row.latitude === null ? null : { latitude: row.latitude, longitude: row.longitude },
  nmdpraLicenceNo: row.nmdpraLicenceNo,
  recordingMode: row.recordingMode,
  archived: row.archivedAt !== null,
});
const tankView = (row: typeof tanks.$inferSelect) => ({
  id: row.id,
  name: row.name,
  productId: row.productId,
  capacityMilli: row.capacityMilli,
  lowLevelMilli: row.lowLevelMilli,
  lowLevelPercent: row.lowLevelPercent,
  deadStockMilli: row.deadStockMilli,
  archived: row.archivedAt !== null,
});
const pumpView = (row: typeof pumps.$inferSelect) => ({
  id: row.id,
  name: row.name,
  archived: row.archivedAt !== null,
});
const nozzleView = (row: typeof nozzles.$inferSelect) => ({
  name: row.name,
  tankId: row.tankId,
  archived: row.archivedAt !== null,
});
