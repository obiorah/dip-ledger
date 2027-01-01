/** The rows under each key, in the order they came. */
export function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const found = new Map<string, T[]>();
  for (const row of rows) {
    const held = found.get(keyOf(row));
    if (held) held.push(row);
    else found.set(keyOf(row), [row]);
  }
  return found;
}
