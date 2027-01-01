import { z } from 'zod';

// NOT-04: when the daily owner summary goes out. One time for the business.
export const summaryTimeInput = z
  .object({
    /** HH:MM, Africa/Lagos. */
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, 24-hour'),
  })
  .strict();
export type SummaryTimeInput = z.infer<typeof summaryTimeInput>;

export interface SummaryTime {
  time: string;
  /** PLT-14: when the trading day starts, so Settings can say which day a time covers. */
  tradingDayStart: string;
  /** The next summary: when, which trading day, and whether that day is over by then. */
  next: { at: string; tradingDay: string; whole: boolean };
}
