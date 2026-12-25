import { expect } from 'vitest';

/** A shared table's markup in its two layouts: the table, then the stacked rows for phones. */
export function layouts(html: string): { desk: string; mob: string } {
  const desk = html.indexOf('<div class="desk">');
  const mob = html.indexOf('<ul class="mob');
  expect(desk).toBeGreaterThanOrEqual(0);
  expect(mob).toBeGreaterThan(desk);
  return { desk: html.slice(desk, mob), mob: html.slice(mob) };
}

/** How often `pattern` appears in the table, checked to be the same in the stacked rows. */
export function countInBoth(html: string, pattern: RegExp): number {
  const { desk, mob } = layouts(html);
  const inDesk = desk.match(pattern)?.length ?? 0;
  expect(mob.match(pattern)?.length ?? 0).toBe(inDesk);
  return inDesk;
}
