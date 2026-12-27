import { APP_VERSION_HEADER } from '@dip-ledger/contracts';
import { APP_VERSION } from '../app-version';
import { bytesToBase64 } from './printer';

// POS-07: the tenant's logo for the receipt printer, fetched once while online when the printer is chosen.
// The API's URL comes from configuration, as in App.tsx.

/** The logo file as base64, or null when there is none or it cannot be fetched now. */
export async function fetchLogo(
  token: string,
  apiUrl = process.env.EXPO_PUBLIC_API_URL,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  if (!apiUrl) return null;
  try {
    const settings = await fetchImpl(new URL('/settings', apiUrl).toString(), {
      headers: { authorization: `Bearer ${token}`, [APP_VERSION_HEADER]: APP_VERSION },
    });
    if (!settings.ok) return null;
    const { logoUrl } = (await settings.json()) as { logoUrl?: string | null };
    if (!logoUrl) return null;
    const image = await fetchImpl(logoUrl);
    if (!image.ok) return null;
    return bytesToBase64(new Uint8Array(await image.arrayBuffer()));
  } catch {
    return null;
  }
}
