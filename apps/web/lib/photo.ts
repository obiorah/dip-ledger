// NFR-22, SHF-13: a photo chosen in the back office is made smaller in the browser before it is sent, as
// the station app does with its camera: JPEG, at most PHOTO_LONGEST_SIDE on its longest side.
import { MAX_PHOTO_BYTES, PHOTO_CONTENT_TYPE, PHOTO_QUALITY, photoFit } from '@dip-ledger/domain';

/** A photo ready to send, or why it cannot be. */
export type ReadyPhoto = { blob: Blob } | { problem: string };

export const PHOTO_TOO_LARGE =
  'The photo is too large, even made smaller. Choose a clearer, smaller one.';
export const PHOTO_UNREADABLE = 'The file could not be read as a picture. Choose a photo.';

/** The compressed photo checked against the limit the API keeps. */
export function checkedPhoto(blob: Blob | null): ReadyPhoto {
  if (!blob || blob.size === 0) return { problem: PHOTO_UNREADABLE };
  if (blob.size > MAX_PHOTO_BYTES) return { problem: PHOTO_TOO_LARGE };
  return { blob };
}

/** Draws the picture smaller on a canvas and writes it as JPEG. */
export async function compressPhoto(file: File): Promise<ReadyPhoto> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return { problem: PHOTO_UNREADABLE };
  }
  const { width, height } = photoFit(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return { problem: PHOTO_UNREADABLE };
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) =>
    canvas.toBlob(done, PHOTO_CONTENT_TYPE, PHOTO_QUALITY),
  );
  return checkedPhoto(blob);
}

/** What sending a photo needs from the API client. */
export interface PhotoSender {
  storeDocument: (
    input: {
      id: string;
      docType: 'terminal_summary' | 'lodgement_slip';
      entityId: string;
      nozzleId: null;
      contentType: typeof PHOTO_CONTENT_TYPE;
      sizeBytes: number;
    },
    photo: Blob,
  ) => Promise<void>;
}

/**
 * SHF-13: keeps the photo of a terminal's end-of-day slip with the total just saved. Throws a message
 * for the person when it cannot; the total stays saved either way (NFR-22: a photo never blocks a save).
 */
export const storeTerminalPhoto = (sender: PhotoSender, terminalTotalId: string, ...rest: Rest) =>
  storePhoto(sender, 'terminal_summary', terminalTotalId, ...rest);

/** RPT-09: keeps the photo of a lodgement's slip, in the same way. */
export const storeLodgementSlip = (sender: PhotoSender, lodgementId: string, ...rest: Rest) =>
  storePhoto(sender, 'lodgement_slip', lodgementId, ...rest);

type Rest = [file: File, compress?: (file: File) => Promise<ReadyPhoto>, newId?: () => string];

async function storePhoto(
  sender: PhotoSender,
  docType: 'terminal_summary' | 'lodgement_slip',
  entityId: string,
  file: File,
  compress: (file: File) => Promise<ReadyPhoto> = compressPhoto,
  newId: () => string = () => crypto.randomUUID(),
): Promise<void> {
  const ready = await compress(file);
  if ('problem' in ready) throw new Error(ready.problem);
  await sender.storeDocument(
    {
      id: newId(),
      docType,
      entityId,
      nozzleId: null,
      contentType: PHOTO_CONTENT_TYPE,
      sizeBytes: ready.blob.size,
    },
    ready.blob,
  );
}
