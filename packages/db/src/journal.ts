/** The part of drizzle-kit's migrations/meta/_journal.json that decides what is applied. */
export interface Journal {
  entries: { idx: number; when: number; tag: string }[];
}

/** One line per problem that would make Drizzle skip a migration, or run another order than the files say. */
export function journalProblems(journal: Journal, files: readonly string[]): string[] {
  const problems: string[] = [];
  let previous: Journal['entries'][number] | undefined;
  for (const [position, entry] of journal.entries.entries()) {
    const number = String(position).padStart(4, '0');
    if (entry.idx !== position || !entry.tag.startsWith(`${number}_`)) {
      problems.push(`${entry.tag}: expected number ${number}; the numbers have a gap or a double`);
    }
    if (previous && entry.when <= previous.when) {
      problems.push(
        `${entry.tag}: its "when" is not later than that of ${previous.tag}, so Drizzle would skip it. Generate it again on top of main.`,
      );
    }
    previous = entry;
  }
  const known = new Set(journal.entries.map((entry) => `${entry.tag}.sql`));
  for (const file of [...files].sort()) {
    if (!known.has(file)) problems.push(`${file}: not in the journal`);
  }
  for (const entry of journal.entries) {
    if (!files.includes(`${entry.tag}.sql`))
      problems.push(`${entry.tag}: in the journal without its .sql file`);
  }
  return problems;
}
