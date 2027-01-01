import { Inject, Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';
import { tenants, type TenantDatabase } from '@dip-ledger/db';
import { TENANT_DATABASE } from '../database/database.module.js';
import { StorageService } from '../storage/storage.service.js';

// RPT-10, NFR-25 (P1.7): the business's logo on its Excel and PDF files.

/** A logo made ready for a file: always a PNG, whatever was uploaded. */
export interface ReportLogo {
  png: Buffer;
  width: number;
  height: number;
}

const MAX_BYTES = 10 * 1024 * 1024;
/** A picture that unfolds to more than this is no logo, and would fill the memory. */
const MAX_PIXELS = 50_000_000;
/** A report does not wait longer than this for the file store. */
const WAIT_MS = 4000;
/** Sharp on paper at the size it is printed. */
const LARGEST = { width: 600, height: 200 };
const TYPES: readonly string[] = ['png', 'jpeg', 'webp'];

/**
 * The picture in these bytes by what it is, not by what its name says, turned upright and made small. Throws for
 * anything that is not a whole PNG, JPEG or WebP.
 */
export async function logoOf(bytes: Uint8Array): Promise<ReportLogo> {
  const picture = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'error' });
  const { format } = await picture.metadata();
  if (!TYPES.includes(format ?? '')) throw new Error(`The logo is a ${format ?? 'unknown file'}`);
  const { data, info } = await picture
    .rotate()
    .resize({ ...LARGEST, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { png: data, width: info.width, height: info.height };
}

/** The size to draw it at inside a box, its shape kept. */
export function logoSize(
  logo: ReportLogo,
  box: { width: number; height: number },
): { width: number; height: number } {
  const scale = Math.min(box.width / logo.width, box.height / logo.height);
  return { width: logo.width * scale, height: logo.height * scale };
}

@Injectable()
export class ReportLogos {
  private readonly logger = new Logger(ReportLogos.name);

  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly storage: StorageService,
  ) {}

  /** The logo, or null without one. A file store that is away or a broken picture never stops a report: the name stays. */
  async read(tenantId: string): Promise<ReportLogo | null> {
    const [tenant] = await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      tx.select({ logo: tenants.logo }).from(tenants),
    );
    if (!tenant?.logo) return null;
    try {
      const bytes = await this.storage.getSmall(tenantId, tenant.logo, MAX_BYTES, WAIT_MS);
      if (!bytes) throw new Error('The logo is too large');
      return await logoOf(bytes);
    } catch (error) {
      this.logger.warn(`A report went out without its logo: ${String(error).slice(0, 200)}`);
      return null;
    }
  }
}
