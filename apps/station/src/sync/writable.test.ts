import {
  barcodeLinkUpload,
  dipUpload,
  expenseUpload,
  deliveryUpload,
  transferArrivalUpload,
  transferUpload,
  fuelSaleUpload,
  goodsReceiptUpload,
  stockCountEntryUpload,
  stockDrumOpeningUpload,
  stockWriteOffUpload,
  stockTransferArrivalUpload,
  stockTransferUpload,
  fuelSaleVoidUpload,
  martSaleUpload,
  martSaleVoidUpload,
  martReturnUpload,
  notificationReadUpload,
  priceReadingUpload,
  pumpTestUpload,
  receiptEmailUpload,
  shiftClosingUpload,
  shiftDecisionUpload,
  shiftOpening,
  shiftRecountUpload,
  terminalTotalUpload,
  tillClosingUpload,
  tillDecisionUpload,
  tillOpening,
} from '@dip-ledger/contracts';
import { memoryLocalSync } from './local-sync';
import { checkWritable, SHOWN_UNTIL_SYNCED, WRITABLE } from './writable';

describe('DEV-03 what the device may write', () => {
  it('SHF-08 a pump test may name its witness by staff number, but not set the name the server checks', () => {
    expect(() => checkWritable('pump_tests', { witness_staff_number: '0003' })).not.toThrow();
    expect(() => checkWritable('pump_tests', { witness: 'Staff no. 0003' })).toThrow(
      'pump_tests has no column witness',
    );
    expect(WRITABLE.pump_tests).not.toContain('witness');
  });

  it('DEV-03 the in-memory store the tests use refuses what the device outbox refuses', async () => {
    const local = memoryLocalSync();
    await expect(local.save('pump_tests', { witness: 'Grace' }, 'user-1')).rejects.toThrow(
      'has no column witness',
    );
    await expect(local.save('settings', {}, 'user-1')).rejects.toThrow('not a local table');
    expect(local.saved).toEqual([]);
  });
});

type Shaped = { shape: Record<string, unknown> } | { options: readonly Shaped[] };
const keysOf = (schema: Shaped): string[] =>
  'shape' in schema ? Object.keys(schema.shape) : schema.options.flatMap(keysOf);

/** What the server takes from each table's upload (apps/api: newRecord with these contracts). */
const SERVER_TAKES: Record<string, string[]> = {
  pump_service_events: ['pump_id', 'out_of_service', 'reason'], // Read by hand: pump-service.service.ts.
  shifts: keysOf(shiftOpening),
  fuel_sales: keysOf(fuelSaleUpload),
  fuel_sale_voids: keysOf(fuelSaleVoidUpload),
  shift_price_readings: keysOf(priceReadingUpload),
  pump_tests: keysOf(pumpTestUpload as unknown as Shaped),
  shift_closings: keysOf(shiftClosingUpload),
  shift_declarations: keysOf(shiftRecountUpload),
  shift_decisions: keysOf(shiftDecisionUpload),
  terminal_totals: keysOf(terminalTotalUpload),
  notification_reads: keysOf(notificationReadUpload),
  till_sessions: keysOf(tillOpening),
  mart_sales: keysOf(martSaleUpload),
  barcode_links: keysOf(barcodeLinkUpload),
  receipt_emails: keysOf(receiptEmailUpload),
  mart_sale_voids: keysOf(martSaleVoidUpload),
  mart_returns: keysOf(martReturnUpload),
  till_closings: keysOf(tillClosingUpload),
  till_decisions: keysOf(tillDecisionUpload),
  dips: keysOf(dipUpload),
  deliveries: keysOf(deliveryUpload),
  tank_transfers: keysOf(transferUpload),
  tank_transfer_arrivals: keysOf(transferArrivalUpload),
  goods_receipts: keysOf(goodsReceiptUpload),
  stock_count_entries: keysOf(stockCountEntryUpload),
  stock_write_offs: keysOf(stockWriteOffUpload),
  stock_drum_openings: keysOf(stockDrumOpeningUpload as unknown as Shaped),
  stock_transfers: keysOf(stockTransferUpload),
  stock_transfer_arrivals: keysOf(stockTransferArrivalUpload),
  expenses: keysOf(expenseUpload),
};
const sorted = (list: Iterable<string>) => [...new Set(list)].sort();

describe('SHF-08 the station writes no field only the server may set', () => {
  it.each(Object.keys(WRITABLE))(
    'SHF-08 %s sends what the server takes, and only its own copy of the rest',
    (table) => {
      const shown = SHOWN_UNTIL_SYNCED[table] ?? [];
      const sent = WRITABLE[table]!.filter((column) => !shown.includes(column));
      expect(sorted(sent)).toEqual(sorted(SERVER_TAKES[table]!));
      for (const column of shown) expect(SERVER_TAKES[table]).not.toContain(column);
    },
  );

  it('SHF-08 every synced table is checked', () => {
    expect(sorted(Object.keys(SERVER_TAKES))).toEqual(sorted(Object.keys(WRITABLE)));
  });

  it('SHF-08 the test store refuses a column the server sets, as the phone does', () => {
    expect(() => checkWritable('pump_tests', { witness_name: 'Tunde Bakare' })).toThrow(
      'pump_tests has no column witness_name',
    );
    expect(() => checkWritable('shift_decisions', { decided_by: 'someone' })).toThrow();
    expect(() => checkWritable('shifts', { tenant_id: 'another' })).toThrow();
  });
});
