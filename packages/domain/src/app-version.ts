// DEV-12: whether a station app build is new enough to upload.

const VERSION = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/;

function parts(version: string): number[] | null {
  const match = VERSION.exec(version.trim());
  return match ? match.slice(1).map(Number) : null;
}

/**
 * DEV-12: whether an app version (major.minor.patch) is at least the minimum. With no minimum every
 * build is supported. A build that sends no version, or one that cannot be read, is older than this
 * check, so it is not.
 */
export function appVersionSupported(
  version: string | null | undefined,
  minimum: string | null,
): boolean {
  if (minimum === null) return true;
  const least = parts(minimum);
  if (!least) throw new Error(`Not a version: ${minimum}`);
  const own = version ? parts(version) : null;
  if (!own) return false;
  for (let i = 0; i < least.length; i++) {
    if (own[i] !== least[i]) return own[i]! > least[i]!;
  }
  return true;
}
