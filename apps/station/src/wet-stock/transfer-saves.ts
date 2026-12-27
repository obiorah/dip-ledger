import { tradingDayOf } from '@dip-ledger/domain';
import type { SaveRow } from './delivery-saves';

/** WET-13: a tank's dip taken for a transfer, with this phone's litres (the server works them out again). */
export interface TransferDip {
  dipMm: number;
  volumeMilli: bigint;
}

/** WET-13: what sending a transfer writes: the sending tank's dips, then the transfer that names them. */
export interface NewTransfer {
  fromTankId: string;
  toStationId: string;
  toTankId: string;
  productId: string;
  truckNo: string | null;
  driverName: string | null;
  before: TransferDip;
  after: TransferDip;
}

/** WET-13: what recording a transfer's arrival writes: the receiving tank's dips, then the arrival. */
export interface NewArrival {
  transferId: string;
  toTankId: string;
  before: TransferDip;
  after: TransferDip;
}

/**
 * WET-13: the sending tank's dips before and after, then the transfer. The stock leaves the tank when the
 * server takes it; the litres here are this phone's preview until the server's row comes down.
 */
export async function sendTransfer(input: {
  save: SaveRow;
  tradingDayStart: string;
  transfer: NewTransfer;
}): Promise<string> {
  const { transfer } = input;
  const beforeId = await input.save('dips', (at) =>
    dipRow(transfer.fromTankId, transfer.before, 'transfer_before', at, input.tradingDayStart),
  );
  const afterId = await input.save('dips', (at) =>
    dipRow(transfer.fromTankId, transfer.after, 'transfer_after', at, input.tradingDayStart),
  );
  return input.save('tank_transfers', (at) => ({
    from_tank_id: transfer.fromTankId,
    to_station_id: transfer.toStationId,
    to_tank_id: transfer.toTankId,
    before_dip_id: beforeId,
    after_dip_id: afterId,
    truck_no: transfer.truckNo,
    driver_name: transfer.driverName,
    sent_at: at.toISOString(),
    // Shown until the server's row comes down.
    product_id: transfer.productId,
    sent_milli: (transfer.before.volumeMilli - transfer.after.volumeMilli).toString(),
    trading_day: tradingDayOf(at, input.tradingDayStart),
  }));
}

/** WET-13: the receiving tank's dips before and after, then the arrival; the stock enters the tank then. */
export async function recordArrival(input: {
  save: SaveRow;
  tradingDayStart: string;
  arrival: NewArrival;
}): Promise<string> {
  const { arrival } = input;
  const beforeId = await input.save('dips', (at) =>
    dipRow(arrival.toTankId, arrival.before, 'transfer_before', at, input.tradingDayStart),
  );
  const afterId = await input.save('dips', (at) =>
    dipRow(arrival.toTankId, arrival.after, 'transfer_after', at, input.tradingDayStart),
  );
  return input.save('tank_transfer_arrivals', (at) => ({
    transfer_id: arrival.transferId,
    before_dip_id: beforeId,
    after_dip_id: afterId,
    arrived_at: at.toISOString(),
    // Shown until the server's row comes down.
    received_milli: (arrival.after.volumeMilli - arrival.before.volumeMilli).toString(),
    trading_day: tradingDayOf(at, input.tradingDayStart),
  }));
}

function dipRow(
  tankId: string,
  dip: TransferDip,
  purpose: 'transfer_before' | 'transfer_after',
  at: Date,
  tradingDayStart: string,
) {
  return {
    tank_id: tankId,
    purpose,
    dip_mm: dip.dipMm,
    water_mm: null,
    volume_milli: dip.volumeMilli.toString(),
    dipped_at: at.toISOString(),
    trading_day: tradingDayOf(at, tradingDayStart),
  };
}
