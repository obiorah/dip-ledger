// NFR-22, SHF-01, SHF-13, WET-01 (P1.4): document photos, stored with their type and the record they belong to, and
// counted against the plan's storage (storage_gb, per tenant).

/** The kinds of photo a record can carry. */
export const DOCUMENT_TYPES = [
  'meter_photo',
  'terminal_summary',
  'dip_photo',
  'expense_receipt',
  'write_off_photo',
  'lodgement_slip',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** The records a photo can belong to, by document type. */
export const DOCUMENT_ENTITY: Readonly<
  Record<DocumentType, 'shift' | 'terminal_total' | 'dip' | 'expense' | 'write_off' | 'lodgement'>
> = {
  /** SHF-01: an opening meter, so the shift and its nozzle. */
  meter_photo: 'shift',
  /** SHF-13: the terminal's printed summary. */
  terminal_summary: 'terminal_total',
  /** WET-01: the dipstick at its reading, an optional photo of the dip. */
  dip_photo: 'dip',
  /** EXP1-01: the receipt of an expense, an optional photo kept under RECEIPT_MAX_BYTES (EXP1-06). */
  expense_receipt: 'expense',
  /** INV-07: the goods written off, an optional photo. */
  write_off_photo: 'write_off',
  /** RPT-09: the bank's slip of a lodgement, an optional photo. */
  lodgement_slip: 'lodgement',
};

/** Photos are JPEG only: the camera writes JPEG, and one type keeps the check simple. */
export const PHOTO_CONTENT_TYPE = 'image/jpeg';

/**
 * The largest photo kept. The station app takes pictures at JPEG quality PHOTO_QUALITY, which on a phone
 * camera comes to a few hundred kilobytes; this leaves room and refuses an original-size file.
 */
export const MAX_PHOTO_BYTES = 2_000_000;

/** The JPEG quality (0 to 1) the station app takes photos at. */
export const PHOTO_QUALITY = 0.4;

/**
 * The widest side a photo is taken or sent at: enough to read a meter or a slip, small enough to send.
 * TODO(PRD-GAP): NFR-22 says "compressed" without a size; 1600 px and MAX_PHOTO_BYTES are the default.
 */
export const PHOTO_LONGEST_SIDE = 1600;

/** The size a width × height picture is brought down to, keeping its shape; a smaller one stays. */
export function photoFit(width: number, height: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= PHOTO_LONGEST_SIDE) return { width, height };
  const scale = PHOTO_LONGEST_SIDE / longest;
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

const BYTES_PER_GB = 1_000_000_000n;

/** The plan's storage in bytes; null is unlimited. */
export function storageLimitBytes(storageGb: bigint | null): bigint | null {
  return storageGb === null ? null : storageGb * BYTES_PER_GB;
}

/** BR-SUB-04: whether one more file of `adding` bytes fits in the plan's storage. */
export function hasRoomFor(usedBytes: bigint, adding: bigint, storageGb: bigint | null): boolean {
  const limit = storageLimitBytes(storageGb);
  return limit === null || usedBytes + adding <= limit;
}

/**
 * Where a photo lives inside its tenant's prefix: its type, then its record, then its own id, so the
 * object names what it is even without its row.
 */
export function documentPath(type: DocumentType, entityId: string, documentId: string): string {
  return `documents/${type}/${entityId.toLowerCase()}/${documentId.toLowerCase()}.jpg`;
}

/** Whether these bytes start like a JPEG file (FF D8 FF). */
export function looksLikeJpeg(head: Uint8Array): boolean {
  return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
}
