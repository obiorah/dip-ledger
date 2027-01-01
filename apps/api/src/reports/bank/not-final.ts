/** RPT-09: why the figures can still change; the frame shows a first note that starts "Not final" as a warning. */
export function notFinalNotes(openDays: readonly unknown[], endsToday: boolean): string[] {
  if (openDays.length > 0)
    return [
      `Not final: on ${openDays.length} ${openDays.length === 1 ? 'day' : 'days'} a shift or till is open, waiting for approval or reopened.`,
    ];
  return endsToday ? ['Not final: today is not over, and a late upload can still add to it.'] : [];
}
