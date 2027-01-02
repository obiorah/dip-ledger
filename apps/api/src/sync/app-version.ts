import { HttpException, HttpStatus } from '@nestjs/common';
import { desc, lte, minAppVersions, type TenantTx } from '@dip-ledger/db';
import { APP_UPDATE_REQUIRED } from '@dip-ledger/contracts';
import { appVersionSupported } from '@dip-ledger/domain';

/** DEV-12: the oldest app version that may upload now, or null when there is no minimum. */
export async function minimumAppVersionNow(
  tx: TenantTx,
  now: Date = new Date(),
): Promise<string | null> {
  const [row] = await tx
    .select({ version: minAppVersions.version })
    .from(minAppVersions)
    .where(lte(minAppVersions.effectiveAt, now))
    .orderBy(desc(minAppVersions.effectiveAt), desc(minAppVersions.createdAt))
    .limit(1);
  return row?.version ?? null;
}

/** DEV-12: why an app gets no new data, or null when it is new enough. An app that sends no version is too old. */
export function updateRequired(appVersion: string | null, minimum: string | null) {
  if (minimum === null || appVersionSupported(appVersion, minimum)) return null;
  return {
    code: APP_UPDATE_REQUIRED,
    message:
      `This version of Dip Ledger is too old to sync. Update the app to ${minimum} or later. ` +
      'Nothing is lost: records stay on the device until then.',
    version: minimum,
  } as const;
}

/** DEV-12: refuses the whole upload before any of it is recorded; the device keeps its changes. */
export function appUpdateRequired(minimumAppVersion: string): HttpException {
  return new HttpException(
    {
      code: APP_UPDATE_REQUIRED,
      message:
        `This version of Dip Ledger is too old to upload. Update the app to ${minimumAppVersion} ` +
        'or later. Nothing is lost: records stay on the device until then.',
      minimumAppVersion,
    },
    // 426 Upgrade Required: Nest has no name for it.
    426 as HttpStatus,
  );
}
