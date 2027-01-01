import { z } from 'zod';

/**
 * NFR-04: the name of a person or a business, which our emails carry to people who do not know the sender. A web address
 * in it would be a link in an email from us, so it is not a name.
 */
export const nameInEmails = (most: number, empty?: string) =>
  z
    .string()
    .trim()
    .min(1, empty)
    .max(most)
    .refine((name) => !/:\/\/|\bwww\./i.test(name), 'Leave out the web address');
