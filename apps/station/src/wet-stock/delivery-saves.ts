import { tradingDayOf } from '@dip-ledger/domain';
import type { AfterTank, NewDelivery, StartTank } from './DeliveryScreen';
import type { DeliveryDraft, WetStockStore } from './wet-stock-store';

/** Saves a row on the device and gives its id; `at` is the moment it is saved (DEV-03). */
export type SaveRow = (
  table: string,
  values: (at: Date) => Record<string, unknown>,
) => Promise<string>;

/**
 * WET-03: the discharge starts. The dips before are saved as records of their own, so they sync even if
 * the delivery is cancelled; the waybill waits on the device as a draft until the dips after.
 */
export async function startDelivery(input: {
  save: SaveRow;
  store: WetStockStore;
  tradingDayStart: string;
  startedAt: Date;
  draft: Omit<DeliveryDraft, 'tanks' | 'startedAt'>;
  tanks: StartTank[];
}): Promise<void> {
  const tanks: DeliveryDraft['tanks'] = [];
  for (const tank of input.tanks) {
    const id = await input.save('dips', (at) => dipRow(tank, 'delivery_before', at, input));
    tanks.push({
      tankId: tank.tankId,
      beforeDipId: id,
      beforeMm: tank.dipMm,
      beforeMilli: tank.volumeMilli.toString(),
      nothingSold: tank.nothingSold,
      meters: tank.meters,
    });
  }
  await input.store.saveDraft({ ...input.draft, startedAt: input.startedAt.toISOString(), tanks });
}

/** WET-03, WET-04: the dips after, then the delivery that names them; the draft goes. */
export async function confirmDelivery(input: {
  save: SaveRow;
  store: WetStockStore;
  tradingDayStart: string;
  delivery: Omit<NewDelivery, 'tanks'>;
  after: AfterTank[];
}): Promise<void> {
  const { draft } = input.delivery;
  const afterIds = new Map<string, string>();
  for (const tank of input.after)
    afterIds.set(
      tank.tankId,
      await input.save('dips', (at) => dipRow(tank, 'delivery_after', at, input)),
    );
  await input.save('deliveries', (at) => ({
    product_id: draft.productId,
    depot: draft.depot,
    supplier: draft.supplier,
    waybill_no: draft.waybillNo,
    truck_no: draft.truckNo,
    driver_name: draft.driverName,
    seal_numbers: draft.sealNumbers || null,
    waybill_milli: draft.waybillMilli,
    discharge_started_at: draft.startedAt,
    discharge_ended_at: at.toISOString(),
    claim_note: input.delivery.claimNote,
    product_cost_per_unit_kobo: input.delivery.productCostPerUnitKobo?.toString() ?? null,
    freight_kobo: input.delivery.freightKobo?.toString() ?? null,
    other_costs_kobo: input.delivery.otherCostsKobo?.toString() ?? null,
    tanks: JSON.stringify(
      draft.tanks.map((tank) => ({
        tank_id: tank.tankId,
        before_dip_id: tank.beforeDipId,
        after_dip_id: afterIds.get(tank.tankId),
        nothing_sold: tank.nothingSold,
        meters: (input.after.find((each) => each.tankId === tank.tankId)?.meters ?? []).map(
          (meter) => ({
            nozzle_id: meter.nozzleId,
            before_meter: meter.before,
            after_meter: meter.after,
          }),
        ),
      })),
    ),
    // BR-WET-04: this phone's preview, shown until the server's figures come down.
    received_milli: input.delivery.receivedMilli.toString(),
    short_milli: input.delivery.shortMilli.toString(),
    // TODO(PRD-GAP): a delivery's trading day is that of the discharge's end (the server does the same).
    trading_day: tradingDayOf(at, input.tradingDayStart),
  }));
  await input.store.saveDraft(null);
}

function dipRow(
  tank: { tankId: string; dipMm: number; volumeMilli: bigint },
  purpose: 'delivery_before' | 'delivery_after',
  at: Date,
  input: { tradingDayStart: string },
) {
  return {
    tank_id: tank.tankId,
    purpose,
    dip_mm: tank.dipMm,
    water_mm: null,
    volume_milli: tank.volumeMilli.toString(),
    dipped_at: at.toISOString(),
    trading_day: tradingDayOf(at, input.tradingDayStart),
  };
}
