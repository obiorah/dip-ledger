// NFR-13: kept apart from error-reports.ts, which needs the phone: the stores are also run without one
// (apps/api/test/sync/phone.ts).

type Report = (error: unknown, where: string) => void;
let report: Report | null = null;

export function reportErrorsTo(next: Report): void {
  report = next;
}

/** An error the app caught and went on from. `where` is a code name, never words of a person. */
export function reportError(error: unknown, where: string): void {
  report?.(error, where);
}
