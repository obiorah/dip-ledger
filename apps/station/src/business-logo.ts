import { column, Table } from '@powersync/react-native';
import type { TillDb } from './till/till-store';

// SHF-15, NFR-25: the business's logo kept on the phone, so a shift report made without a connection has it too.

/** One row; local only. `logo_key` is the key in `tenants.logo`: another one means another logo. */
const business_logo = new Table(
  { logo_key: column.text, content: column.text },
  { localOnly: true },
);
export const LOGO_TABLES = { business_logo };
const LOGO_ROW = 'logo';

/** A picture of more base64 than this (about 3 MB) would make every PDF slow; the name alone heads it then. */
const MAX_BASE64 = 4_000_000;

/** What a picture is by its first bytes, as base64 begins. Anything else is no picture and is not kept. */
const TYPES: readonly (readonly [string, string])[] = [
  ['iVBORw0KGgo', 'image/png'],
  ['/9j/', 'image/jpeg'],
  ['UklGR', 'image/webp'],
];

/** The picture as an address to put in a page, or null when it is not one. */
export function logoAddress(base64: string | null): string | null {
  const type = base64 && TYPES.find(([start]) => base64.startsWith(start))?.[1];
  return type && /^[A-Za-z0-9+/]+=*$/.test(base64) ? `data:${type};base64,${base64}` : null;
}

export interface BusinessLogo {
  /** The logo as an address to put in a page; null without one, or while this phone has not fetched it. */
  address(): Promise<string | null>;
  /** While online: fetches the logo when the business has another than the one kept here. */
  refresh(fetchLogo: () => Promise<string | null>): Promise<void>;
}

export function sqliteBusinessLogo(db: Pick<TillDb, 'getAll' | 'writeTransaction'>): BusinessLogo {
  const read = async () => {
    const [tenant] = await db.getAll<{ logo: string | null }>('SELECT logo FROM tenants LIMIT 1');
    const [kept] = await db.getAll<{ logo_key: string; content: string | null }>(
      'SELECT logo_key, content FROM business_logo WHERE id = ?',
      [LOGO_ROW],
    );
    return { wanted: tenant?.logo ?? null, kept: kept ?? null };
  };
  return {
    async address() {
      const { wanted, kept } = await read();
      // A logo that was changed or taken away is not shown any more.
      return wanted !== null && kept?.logo_key === wanted ? logoAddress(kept.content) : null;
    },
    async refresh(fetchLogo) {
      const { wanted, kept } = await read();
      if (wanted === (kept?.logo_key ?? null)) return;
      const content = wanted === null ? null : await fetchLogo();
      // Not fetched: asked for again at the next sync.
      if (wanted !== null && content === null) return;
      await db.writeTransaction(async (tx) => {
        await tx.execute('DELETE FROM business_logo WHERE id = ?', [LOGO_ROW]);
        if (wanted === null) return;
        const usable = content !== null && content.length <= MAX_BASE64 && logoAddress(content);
        await tx.execute('INSERT INTO business_logo (id, logo_key, content) VALUES (?, ?, ?)', [
          LOGO_ROW,
          wanted,
          usable ? content : null,
        ]);
      });
    },
  };
}
