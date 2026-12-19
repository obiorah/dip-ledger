import type { PaymentMethod, RECORDING_MODES, VoidReason } from '@dip-ledger/contracts';
import { syncedTime } from './station-setup';

// SHF-01 to SHF-06: how the shift rows on the device become what the screens show: what was downloaded
// together with what was made here and not uploaded yet. Pure, so it is tested without native SQLite.

export type RecordingMode = (typeof RECORDING_MODES)[number];

/** A nozzle of this station that has not been archived. */
export interface NozzleState {
  id: string;
  /** "Pump 1 A" */
  label: string;
  pumpName: string;
  productId: string;
  productName: string;
  unit: string;
  /** The last reading known here, as the server sent it: "1000.00". */
  meterReading: string;
  outOfService: boolean;
}

export interface SaleState {
  id: string;
  nozzleId: string;
  productId: string;
  quantityMilli: bigint;
  amountKobo: bigint;
  method: PaymentMethod;
  reference: string | null;
  soldAt: Date;
  /** SHF-06: why it was voided; null while it counts. */
  voided: VoidReason | null;
}

/** An open shift at this station. */
export interface ShiftState {
  id: string;
  attendantId: string;
  attendantName: string | null;
  mode: RecordingMode;
  openedAt: Date;
  nozzleIds: string[];
  /** Newest first. */
  sales: SaleState[];
}

/** SHF-01: someone who can be given a shift at this station. */
export interface AttendantState {
  userId: string;
  name: string;
}

export interface ShiftNozzleRow {
  id: string;
  name: string;
  pump_name: string;
  product_id: string;
  product_name: string;
  unit: string;
  meter_reading: string;
  /** Whether its pump is out of service comes from `pumpStates`, which knows changes made here. */
  pump_id: string;
}
export interface ShiftRow {
  id: string;
  attendant_id: string;
  mode: string;
  opened_at: string;
  /** Only until the server has answered: the nozzles as uploaded, in JSON. */
  nozzles: string | null;
}
export interface ShiftNozzleLink {
  shift_id: string;
  nozzle_id: string;
}
export interface SaleRow {
  id: string;
  shift_id: string;
  nozzle_id: string;
  product_id: string;
  /** Amounts and quantities are read as text (BR-NUM-01). */
  quantity_milli: string;
  amount_kobo: string;
  method: string;
  reference: string | null;
  sold_at: string;
}
export interface VoidRow {
  sale_id: string;
  reason: string;
}

export function nozzleStates(
  rows: readonly ShiftNozzleRow[],
  pumps: readonly { id: string; outOfService: boolean }[],
): NozzleState[] {
  const out = new Set(pumps.filter((pump) => pump.outOfService).map((pump) => pump.id));
  return rows.map((row) => ({
    id: row.id,
    label: `${row.pump_name} ${row.name}`,
    pumpName: row.pump_name,
    productId: row.product_id,
    productName: row.product_name,
    unit: row.unit,
    meterReading: row.meter_reading,
    outOfService: out.has(row.pump_id),
  }));
}

export function shiftStates(
  shifts: readonly ShiftRow[],
  links: readonly ShiftNozzleLink[],
  sales: readonly SaleRow[],
  voids: readonly VoidRow[],
  attendants: readonly AttendantState[],
): ShiftState[] {
  const voidOf = new Map(voids.map((row) => [row.sale_id, row.reason as VoidReason]));
  const nameOf = new Map(attendants.map((person) => [person.userId, person.name]));
  const salesOf = new Map<string, SaleState[]>();
  for (const row of sales) {
    const list = salesOf.get(row.shift_id) ?? [];
    list.push({
      id: row.id,
      nozzleId: row.nozzle_id,
      productId: row.product_id,
      quantityMilli: BigInt(row.quantity_milli),
      amountKobo: BigInt(row.amount_kobo),
      method: row.method as PaymentMethod,
      reference: row.reference,
      soldAt: syncedTime(row.sold_at),
      voided: voidOf.get(row.id) ?? null,
    });
    salesOf.set(row.shift_id, list);
  }
  return shifts
    .map((row) => ({
      id: row.id,
      attendantId: row.attendant_id,
      attendantName: nameOf.get(row.attendant_id) ?? null,
      mode: row.mode as RecordingMode,
      openedAt: syncedTime(row.opened_at),
      nozzleIds: [
        ...new Set([
          ...links.filter((link) => link.shift_id === row.id).map((link) => link.nozzle_id),
          ...(row.nozzles
            ? (JSON.parse(row.nozzles) as { nozzle_id: string }[]).map((nozzle) => nozzle.nozzle_id)
            : []),
        ]),
      ],
      sales: (salesOf.get(row.id) ?? []).sort((a, b) => b.soldAt.getTime() - a.soldAt.getTime()),
    }))
    .sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime());
}

/** What a shift has taken so far, without voided sales. */
export function takings(shift: ShiftState): { count: number; amountKobo: bigint } {
  const counted = shift.sales.filter((sale) => !sale.voided);
  return {
    count: counted.length,
    amountKobo: counted.reduce((total, sale) => total + sale.amountKobo, 0n),
  };
}

/** SHF-02: the open shifts a person sells in: only their own, and only ones that record every sale. */
export function sellingShifts(shifts: readonly ShiftState[], userId: string): ShiftState[] {
  return shifts.filter((shift) => shift.attendantId === userId && shift.mode === 'per_transaction');
}
