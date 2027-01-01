import { z } from 'zod';
import { nameInEmails } from './names.js';

// PLT-14 tenant settings. Every field is optional in an update; null clears an optional field.
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

const kobo = z.string().regex(/^\d{1,15}$/, 'Use an amount of zero or more');

export const updateSettingsInput = z
  .object({
    name: nameInEmails(160).optional(),
    address: optionalText(500),
    rcNumber: optionalText(40),
    tin: optionalText(40),
    /** HH:MM, Africa/Lagos. */
    tradingDayStart: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, 24-hour')
      .optional(),
    currencyDisplay: z.enum(['symbol', 'code']).optional(),
    receiptFooter: optionalText(500),
    /** PLT-07: 1 to 240 minutes, default 5 (CTO decision, 16 Dec 2026). */
    deviceIdleMinutes: z.number().int().min(1).max(240).optional(),
    /** BR-SHF-08: the variance bands, in kobo. Both go together, so the order can be checked. */
    varianceTier1Kobo: kobo.optional(),
    varianceTier2Kobo: kobo.optional(),
  })
  .strict()
  .refine(
    ({ varianceTier1Kobo: first, varianceTier2Kobo: second }) =>
      (first === undefined) === (second === undefined) &&
      (first === undefined || second === undefined || BigInt(first) <= BigInt(second)),
    { path: ['varianceTier2Kobo'], message: 'The owner limit can’t be below the manager limit' },
  );
export type UpdateSettingsInput = z.infer<typeof updateSettingsInput>;

export const logoUploadInput = z.object({
  contentType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
});
export type LogoUploadInput = z.infer<typeof logoUploadInput>;

export const setLogoInput = z.object({ key: z.string().min(1).max(512) });
export type SetLogoInput = z.infer<typeof setLogoInput>;
