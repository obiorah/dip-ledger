import { BadRequestException } from '@nestjs/common';
import type { StorageService } from './storage.service.js';

/** The pictures the back office takes, and the ending each is kept under. */
export const IMAGE_ENDINGS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
} as const;

/** The size the files host takes at most (infra/dokploy). */
const IMAGE_MAX_BYTES = 10_000_000;

/** What a picture is by its first bytes, as the ending it is kept under; null for anything else. */
function endingOf(first: Uint8Array): string | null {
  const text = Buffer.from(first).toString('latin1');
  if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (text.startsWith('\xff\xd8\xff')) return 'jpg';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'webp';
  return null;
}

/** NFR-04: refuses a picture that has not arrived, is too large, or is not what its name says. */
export async function assertImageArrived(
  storage: StorageService,
  tenantId: string,
  key: string,
): Promise<void> {
  const refused = (message: string) => new BadRequestException({ code: 'NOT_A_PICTURE', message });
  const size = await storage.size(tenantId, key);
  if (size === null) throw refused('The picture has not arrived. Choose it again.');
  if (size > IMAGE_MAX_BYTES) throw refused('The picture is too large. Choose a smaller one.');
  const ending = endingOf(await storage.firstBytes(tenantId, key, 12));
  if (!ending || !key.endsWith(`.${ending}`))
    throw refused('This is not a PNG, a JPEG or a WebP picture.');
}
