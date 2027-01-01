import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { journalProblems, type Journal } from './journal.js';

// Drizzle applies a migration only if its `when` is later than the last one applied, and says nothing when it
// skips one. Branches that each generate a migration can merge in the other order, so CI checks the journal.

const folder = new URL('../migrations/', import.meta.url);

describe('the migration journal', () => {
  it('is in order, without a gap, a double or a missing file', async () => {
    const journal = JSON.parse(
      await readFile(new URL('meta/_journal.json', folder), 'utf8'),
    ) as Journal;
    const files = (await readdir(folder)).filter((name) => name.endsWith('.sql'));
    expect(journalProblems(journal, files)).toEqual([]);
  });

  const entry = (idx: number, when: number, tag = `${String(idx).padStart(4, '0')}_x`) => ({
    idx,
    when,
    tag,
  });
  const files = (...entries: { tag: string }[]) => entries.map(({ tag }) => `${tag}.sql`);

  it('catches a migration dated before, or at the same moment as, the one it follows', () => {
    for (const when of [5, 10]) {
      const entries = [entry(0, 10), entry(1, when)];
      expect(journalProblems({ entries }, files(...entries))).toEqual([
        '0001_x: its "when" is not later than that of 0000_x, so Drizzle would skip it. Generate it again on top of main.',
      ]);
    }
  });

  it('catches a gap, a double number and a file the journal does not know', () => {
    const gap = [entry(0, 1), entry(2, 2)];
    expect(journalProblems({ entries: gap }, files(...gap))).toHaveLength(1);
    const double = [entry(0, 1), entry(1, 2), entry(1, 3, '0001_y')];
    expect(journalProblems({ entries: double }, files(...double))).toHaveLength(1);
    expect(journalProblems({ entries: [entry(0, 1)] }, ['0000_x.sql', '0001_z.sql'])).toEqual([
      '0001_z.sql: not in the journal',
    ]);
    expect(journalProblems({ entries: [entry(0, 1)] }, [])).toEqual([
      '0000_x: in the journal without its .sql file',
    ]);
  });
});
