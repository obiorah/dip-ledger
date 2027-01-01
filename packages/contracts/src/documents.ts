import { z } from 'zod';

/** As domain DOCUMENT_TYPES, MAX_PHOTO_BYTES and PHOTO_CONTENT_TYPE (the API's tests check they agree). */
export const DOCUMENT_TYPE_VALUES = [
  'meter_photo',
  'terminal_summary',
  'dip_photo',
  'expense_receipt',
  'write_off_photo',
  'lodgement_slip',
] as const;
export const PHOTO_MAX_BYTES = 2_000_000;
export const PHOTO_TYPE = 'image/jpeg';

// NFR-22, SHF-01, SHF-13 (P1.4): a photo of a record. The device or browser asks for an upload link, sends
// the file to it, then says it is stored; only then is the photo kept and counted in the plan's storage.

/** One photo: its own id (made where it was taken), its type and the record it belongs to. */
export const documentInput = z
  .strictObject({
    id: z.uuid(),
    docType: z.enum(DOCUMENT_TYPE_VALUES),
    /**
     * The shift (meter_photo), terminal total (terminal_summary), dip (dip_photo), expense (expense_receipt),
     * write-off (write_off_photo) or lodgement (lodgement_slip).
     */
    entityId: z.uuid(),
    /** SHF-01: the nozzle whose opening meter a meter photo shows. */
    nozzleId: z.uuid().nullable().default(null),
    contentType: z.literal(PHOTO_TYPE),
    sizeBytes: z
      .number()
      .int()
      .min(1, 'The photo is empty')
      .max(PHOTO_MAX_BYTES, 'The photo is too large'),
  })
  .refine((input) => (input.docType === 'meter_photo') === (input.nozzleId !== null), {
    path: ['nozzleId'],
    message: 'A meter photo names its nozzle, and only a meter photo does',
  });
export type DocumentInput = z.input<typeof documentInput>;

/** The link to send the file to, or `stored` when this photo is already kept. */
export const documentUpload = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('upload'),
    uploadUrl: z.string(),
    /** Headers the upload must carry, as the link was signed with them. */
    headers: z.record(z.string(), z.string()),
  }),
  z.object({ status: z.literal('stored') }),
]);
export type DocumentUpload = z.infer<typeof documentUpload>;

export const documentListQuery = z.strictObject({
  docType: z.enum(DOCUMENT_TYPE_VALUES),
  entityId: z.uuid(),
});
export type DocumentListQuery = z.input<typeof documentListQuery>;

/** A kept photo and a short-lived link to open it. */
export const documentItem = z.object({
  id: z.uuid(),
  docType: z.enum(DOCUMENT_TYPE_VALUES),
  entityId: z.uuid(),
  nozzleId: z.uuid().nullable(),
  sizeBytes: z.string(),
  storedAt: z.string(),
  url: z.string(),
});
export type DocumentItem = z.infer<typeof documentItem>;
export const documentList = z.object({ documents: z.array(documentItem) });
export type DocumentList = z.infer<typeof documentList>;
