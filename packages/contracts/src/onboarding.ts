import { z } from 'zod';

/** ONB-05: the owner's sample business, if there is one. */
export type SampleState =
  | { state: 'none' }
  | { state: 'ready'; tenantId: string }
  /** Asked for; the worker has not finished. */
  | { state: 'removing' };

/** ONB-04: puts a setup step away, or brings it back. The API checks the step against SETUP_STEPS. */
export const dismissSetupStepInput = z
  .object({ step: z.string().min(1).max(40), dismissed: z.boolean() })
  .strict();
export type DismissSetupStepInput = z.infer<typeof dismissSetupStepInput>;
