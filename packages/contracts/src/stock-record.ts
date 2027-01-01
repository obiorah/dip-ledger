import { z } from 'zod';

// RPT-10 (ADR 0027): the columns of the NMDPRA records, as the business wants them. As domain StockRecordLayout.

const DAILY = [
  'day',
  'product',
  'unit',
  'opening',
  'received',
  'waybills',
  'depots',
  'moved',
  'sold',
  'closing',
  'variance',
  'dips',
] as const;
const MONTHLY = [
  'month',
  'product',
  'unit',
  'opening',
  'deliveries',
  'received',
  'moved',
  'sold',
  'closing',
  'variance',
  'noDip',
] as const;

const table = <K extends string>(keys: readonly K[]) =>
  z
    .array(
      z.strictObject({
        key: z.enum(keys as readonly [K, ...K[]]),
        label: z
          .string()
          .trim()
          .min(1, 'Give every column a name')
          .max(40, 'Use 40 letters or fewer'),
        shown: z.boolean(),
      }),
    )
    .refine((columns) => new Set(columns.map(({ key }) => key)).size === columns.length, {
      message: 'A column is there twice',
    })
    .refine((columns) => columns.some(({ shown }) => shown), {
      message: 'Show at least one column',
    });

export const stockRecordLayoutInput = z.strictObject({
  daily: table(DAILY),
  monthly: table(MONTHLY),
  monthStartDay: z.number().int().min(1).max(28, 'Choose a day from 1 to 28'),
});
export type StockRecordLayoutInput = z.input<typeof stockRecordLayoutInput>;
export type StockRecordLayoutSettings = z.output<typeof stockRecordLayoutInput>;
