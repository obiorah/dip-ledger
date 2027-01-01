import { z } from 'zod';

// WET-01 to WET-13 (P1.4): what a device uploads for wet stock. Field names are the synced columns'.
// Quantities are strings of digits in thousandths of the product's unit; millimetres are whole numbers.
// When each was made is the upload entry's createdAt, and who by its createdBy.

const id = z.guid('An id is missing');

/** What a dip was taken for (packages/db DIP_PURPOSES). Opening and closing dips make the day (WET-02). */
export const DIP_PURPOSE_VALUES = [
  'opening',
  'closing',
  'check',
  'delivery_before',
  'delivery_after',
  'transfer_before',
  'transfer_after',
] as const;
export type DipPurpose = (typeof DIP_PURPOSE_VALUES)[number];

/** A dip stick is at most a few metres long; 100 m keeps a typing slip out. */
export const MAX_DIP_MM = 100_000;

/** Whole millimetres. PowerSync sends an integer column as a number; the back office sends text. */
const millimetres = (message: string) =>
  z
    .union([z.number(), z.string().regex(/^\d{1,6}$/, message)])
    .transform((value) => Number(value))
    .refine((value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_DIP_MM, message);

/** WET-01: a row of `dips` from a device. The server works out the litres again (BR-WET-01). */
export const dipUpload = z
  .object({
    tank_id: id,
    purpose: z.enum(DIP_PURPOSE_VALUES, 'Choose what the dip is for'),
    dip_mm: millimetres('Type the dip in whole millimetres'),
    // PowerSync leaves empty columns out of an upload.
    water_mm: millimetres('Type the water in whole millimetres')
      .nullish()
      .transform((water) => water ?? null),
  })
  .refine((dip) => dip.water_mm === null || dip.water_mm <= dip.dip_mm, {
    message: 'The water can’t be higher than the dip',
    path: ['water_mm'],
  });

// ---------------------------------------------------------------------------------------------------
// WET-03 to WET-06, WET-11: deliveries.
// ---------------------------------------------------------------------------------------------------

/** Thousandths of the product's unit, more than zero. */
const quantity = z
  .string()
  .regex(/^\d{1,15}$/, 'Use a whole number')
  .transform((text) => BigInt(text))
  .refine((value) => value > 0n, 'Must be more than zero');
/** Kobo, zero allowed. Left out or empty, it is null. */
const optionalKobo = z
  .union([z.string().regex(/^\d{1,15}$/, 'Use an amount of zero or more'), z.literal('')])
  .nullish()
  .transform((text) => (text ? BigInt(text) : null));
const kobo = z
  .string()
  .regex(/^\d{1,15}$/, 'Use an amount of zero or more')
  .transform((text) => BigInt(text));
const meter = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use a meter reading with at most 2 decimal places');
const name = (message: string) => z.string().trim().min(1, message).max(100);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((text) => text || null);
const instant = z.iso.datetime({ offset: true }).transform((text) => new Date(text));

/** A column that holds JSON text: the lists of a record arrive with it, as one change. */
const json = z
  .string()
  .max(20_000)
  .transform((text, context) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'A list in this record cannot be read' });
      return z.NEVER;
    }
  });

/** BR-WET-04: a nozzle of the tank, read before and after the discharge. */
export const deliveryMeter = z.object({
  nozzle_id: id,
  before_meter: meter,
  after_meter: meter,
});

/** WET-03: a tank the truck discharged into, with the ids of its dips before and after (rows of `dips`). */
export const deliveryTank = z
  .object({
    tank_id: id,
    before_dip_id: id,
    after_dip_id: id,
    /**
     * TODO(PRD-GAP): how sales during a discharge are known. Default (CTO, 26 Dec 2026): every nozzle of the
     * tank read before and after, or "Nothing was sold".
     */
    nothing_sold: z.boolean(),
    meters: z.array(deliveryMeter).max(20),
  })
  .refine((tank) => !tank.nothing_sold || tank.meters.length === 0, {
    message: 'Leave out the meters when nothing was sold',
    path: ['meters'],
  })
  .refine((tank) => tank.nothing_sold || tank.meters.length > 0, {
    message: 'Read the meters of the tank’s nozzles, or say nothing was sold',
    path: ['meters'],
  })
  .refine(
    (tank) => new Set(tank.meters.map((reading) => reading.nozzle_id)).size === tank.meters.length,
    { message: 'A nozzle is listed twice', path: ['meters'] },
  );
export type DeliveryTank = z.input<typeof deliveryTank>;

/**
 * WET-03, WET-04, WET-06: a row of `deliveries` from a device. The server works out the received litres and
 * the short delivery again from its own dips (BR-WET-04). The costs are optional: a manager or storekeeper
 * may enter them while receiving, and the accountant can add them later on the web.
 */
export const deliveryUpload = z
  .object({
    product_id: id,
    depot: name('Type the depot'),
    supplier: name('Type the supplier'),
    waybill_no: name('Type the waybill number'),
    truck_no: name('Type the truck number'),
    driver_name: name('Type the driver’s name'),
    seal_numbers: optionalText(200),
    waybill_milli: quantity,
    discharge_started_at: instant,
    discharge_ended_at: instant,
    /** WET-04: needed when the short delivery is above the tolerance; the server says so if it is missing. */
    claim_note: optionalText(500),
    product_cost_per_unit_kobo: optionalKobo,
    freight_kobo: optionalKobo,
    other_costs_kobo: optionalKobo,
    tanks: json.pipe(
      z
        .array(deliveryTank)
        .min(1, 'Choose the tank the truck discharged into')
        .max(10)
        .refine(
          (tanks) => new Set(tanks.map((tank) => tank.tank_id)).size === tanks.length,
          'A tank is listed twice',
        ),
    ),
  })
  .refine((delivery) => delivery.discharge_started_at <= delivery.discharge_ended_at, {
    message: 'The discharge can’t end before it started',
    path: ['discharge_ended_at'],
  })
  .refine(
    (delivery) =>
      delivery.product_cost_per_unit_kobo !== null ||
      (delivery.freight_kobo === null && delivery.other_costs_kobo === null),
    { message: 'Type the product cost per litre first', path: ['product_cost_per_unit_kobo'] },
  );

/** WET-06: costs entered or corrected on the web. A new entry; the latest counts and litres never change. */
export const deliveryCostInput = z.object({
  productCostPerUnitKobo: kobo,
  freightKobo: kobo,
  otherCostsKobo: kobo,
  note: optionalText(300),
});
export type DeliveryCostInput = z.input<typeof deliveryCostInput>;

/** WET-04: how a short-delivery claim ends. */
export const CLAIM_OUTCOMES = ['settled', 'written_off'] as const;
export type ClaimOutcome = (typeof CLAIM_OUTCOMES)[number];
export type ClaimStatus = 'open' | ClaimOutcome;

export const deliveryClaimDecisionInput = z
  .object({
    status: z.enum(CLAIM_OUTCOMES, 'Choose settled or written off'),
    /** What the supplier paid or credited, when settled. */
    amountKobo: optionalKobo,
    note: z.string().trim().min(1, 'Type a note').max(300),
  })
  .refine((decision) => decision.status === 'settled' || decision.amountKobo === null, {
    message: 'Only a settled claim has an amount',
    path: ['amountKobo'],
  });
export type DeliveryClaimDecisionInput = z.input<typeof deliveryClaimDecisionInput>;

/** Which station's deliveries to list, between two trading days. */
export const deliveryListQuery = z
  .object({
    stationId: id,
    from: z.iso.date('Choose a day'),
    to: z.iso.date('Choose a day'),
  })
  .refine((query) => query.from <= query.to, { message: 'The range ends before it starts' });

/** WET-03 to WET-06, WET-11: a delivery as the back office lists it. Quantities and kobo are digit strings. */
export interface DeliveryItem {
  id: string;
  tradingDay: string;
  productId: string;
  productName: string;
  depot: string;
  supplier: string;
  waybillNo: string;
  truckNo: string;
  driverName: string;
  sealNumbers: string | null;
  waybillMilli: string;
  receivedMilli: string;
  shortMilli: string;
  dischargeStartedAt: string;
  dischargeEndedAt: string;
  receivedBy: string | null;
  tanks: { tankId: string; tankName: string; receivedMilli: string; soldDuringMilli: string }[];
  claim: {
    id: string;
    shortMilli: string;
    note: string;
    status: ClaimStatus;
    amountKobo: string | null;
    decisionNote: string | null;
  } | null;
  /** Shown to those who see costs (owners and accountants); null for others. */
  cost: {
    /** The latest entry, or null when no cost was entered: "cost missing" (WET-11). */
    latest: {
      productCostPerUnitKobo: string;
      freightKobo: string;
      otherCostsKobo: string;
      landedKobo: string;
      deliveredUnitCostMillikobo: string;
      enteredAt: string;
    } | null;
    /** BR-WET-06: the station and product's weighted average after this delivery, per whole unit. */
    averageAfterMillikobo: string | null;
    costMissing: boolean;
  } | null;
}

export interface DeliveryList {
  stationId: string;
  seesCosts: boolean;
  deliveries: DeliveryItem[];
}

/**
 * WET-13: a row of `tank_transfers` from the sending station's device. The litres sent are the sending tank's
 * dip before less its dip after, worked out again on the server (BR-WET-01). The stock leaves the sending tank
 * now and enters the receiving tank when the receiver records its arrival dips.
 */
export const transferUpload = z
  .object({
    from_tank_id: id,
    to_station_id: id,
    to_tank_id: id,
    before_dip_id: id,
    after_dip_id: id,
    /** By road only: a transfer to another station goes by road. */
    truck_no: optionalText(100),
    driver_name: optionalText(100),
    sent_at: instant,
  })
  .refine((transfer) => transfer.from_tank_id !== transfer.to_tank_id, {
    message: 'Choose another tank to transfer into',
    path: ['to_tank_id'],
  })
  .refine((transfer) => transfer.before_dip_id !== transfer.after_dip_id, {
    message: 'The dips before and after must be different',
    path: ['after_dip_id'],
  });

/** WET-13: a row of `tank_transfer_arrivals` from the receiving station's device, with its tank's dips. */
export const transferArrivalUpload = z
  .object({
    transfer_id: id,
    before_dip_id: id,
    after_dip_id: id,
    arrived_at: instant,
  })
  .refine((arrival) => arrival.before_dip_id !== arrival.after_dip_id, {
    message: 'The dips before and after must be different',
    path: ['after_dip_id'],
  });

/** WET-13: GET /transfers/targets — the other stations' tanks a transfer from `stationId` can go to. */
export const transferTargetsQuery = z.object({ stationId: id }).strict();
export type TransferTargetsQuery = z.infer<typeof transferTargetsQuery>;

/** Names only, read live by the sending device and never stored on it (DEV-08). */
export const transferTargets = z.object({
  targets: z.array(
    z.object({
      tankId: id,
      tankName: z.string(),
      stationId: id,
      stationName: z.string(),
      productId: id,
    }),
  ),
});
export type TransferTargets = z.infer<typeof transferTargets>;

// ---------------------------------------------------------------------------------------------------
// WET-07 to WET-09: the daily reconciliation of a station's tanks, and the tolerances it is judged by.
// ---------------------------------------------------------------------------------------------------

/** Which station and trading day to reconcile. */
export const wetStockDayQuery = z
  .object({ stationId: id, tradingDay: z.iso.date('Choose a day') })
  .strict();
export type WetStockDayQuery = z.infer<typeof wetStockDayQuery>;

/** WET-08: one tank's day. Quantities are digit strings in thousandths of the product's unit, signed. */
export interface WetStockDayTank {
  tankId: string;
  tankName: string;
  productId: string;
  productName: string;
  /** litre or kg. */
  unit: string;
  /** BR-WET-02: the previous day's closing dip. Null when it is missing. */
  openingMilli: string | null;
  receivedMilli: string;
  transfersInMilli: string;
  /** Net of pump tests, which are shown beside them and not taken off again. */
  meterSalesMilli: string;
  pumpTestsMilli: string;
  /** Phase 2 (ORD-04); "0" until then. */
  bulkSalesMilli: string;
  transfersOutMilli: string;
  expectedClosingMilli: string | null;
  closingMilli: string | null;
  /** WET-01, NFR-22: the opening and closing dips when a photo of them is kept, else null. */
  openingPhotoDipId: string | null;
  closingPhotoDipId: string | null;
  varianceMilli: string | null;
  /** BR-WET-03: variance ÷ dispensed in basis points (−48 is −0.48%). Null when nothing was dispensed. */
  varianceBp: string | null;
  /** WET-09: the tolerance this tank is judged by, in basis points. */
  toleranceBp: number;
  /** within, gain or loss; null while a dip is missing. */
  status: 'within' | 'gain' | 'loss' | null;
  /** WET-07: the closing dip is in and every shift of the day that drew from the tank is closed. */
  final: boolean;
  /** Shifts of the day on this tank that are not closed yet: "Waiting for 1 shift". */
  waitingShifts: number;
  missing: ('opening_dip' | 'closing_dip')[];
}

export interface WetStockDay {
  stationId: string;
  tradingDay: string;
  tanks: WetStockDayTank[];
}

/** WET-09: 0.01% to 100%, in basis points. */
export const MAX_TOLERANCE_BP = 10_000;

/** WET-09: a product's tolerance in the business, or a tank's own when `tankId` is given. */
export const toleranceInput = z
  .object({
    productId: id,
    tankId: id.nullable().default(null),
    toleranceBp: z
      .number('Enter a tolerance')
      .int('Enter the tolerance in hundredths of a percent')
      .min(1, 'A tolerance is above 0%')
      .max(MAX_TOLERANCE_BP, 'A tolerance is at most 100%'),
  })
  .strict();
export type ToleranceInput = z.infer<typeof toleranceInput>;

/** WET-09: what each fuel and tank is judged by, and where that comes from. */
export interface ToleranceList {
  products: {
    productId: string;
    productName: string;
    toleranceBp: number;
    /** set by the business, or the default (assumption A2). */
    source: 'set' | 'default';
  }[];
  /** Tanks with their own tolerance. */
  tanks: {
    tankId: string;
    tankName: string;
    stationId: string;
    stationName: string;
    productId: string;
    toleranceBp: number;
  }[];
}

/** Home: the tanks of every station the caller sees, or of one. */
export const wetStockTodayQuery = z
  .object({ tradingDay: z.iso.date('Choose a day'), stationId: id.optional() })
  .strict();
export type WetStockTodayQuery = z.infer<typeof wetStockTodayQuery>;

/** WET-07, WET-08: each tank's day, and the result of the day before it; stations by name. */
export interface WetStockToday {
  tradingDay: string;
  tanks: {
    stationId: string;
    stationName: string;
    tank: WetStockDayTank;
    yesterday: WetStockTrendDay;
  }[];
}

/** WET-12: how many trading days the loss and gain trend shows. */
export const TREND_DAYS = 30;

/** Which station's trend, ending on which trading day. */
export const wetStockTrendQuery = z
  .object({ stationId: id, to: z.iso.date('Choose a day') })
  .strict();
export type WetStockTrendQuery = z.infer<typeof wetStockTrendQuery>;

/** WET-12: one day of a tank's trend. Null figures are days with a dip missing. */
export interface WetStockTrendDay {
  tradingDay: string;
  varianceMilli: string | null;
  varianceBp: string | null;
  status: 'within' | 'gain' | 'loss' | null;
  final: boolean;
}

/** WET-12: a station's tanks over the TREND_DAYS trading days ending on `to`, oldest first. */
export interface WetStockTrend {
  stationId: string;
  from: string;
  to: string;
  tanks: {
    tankId: string;
    tankName: string;
    productName: string;
    unit: string;
    /** The tolerance the tank is judged by now. */
    toleranceBp: number;
    days: WetStockTrendDay[];
  }[];
}
