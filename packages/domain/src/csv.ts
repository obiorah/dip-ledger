// Reading and writing CSV for imports and exports. No I/O here.

/**
 * CSV text as rows of cells (RFC 4180: quoted cells may hold commas, quotes and line breaks). Accepts a
 * semicolon or a tab as the separator too, as spreadsheets write them, judged from the first line.
 * Blank lines are kept as empty rows, so a row's place in the list is its place in the file.
 */
export function parseCsv(text: string): string[][] {
  return readCsv(text).rows;
}

/** Whether a quote is opened and never closed: then the last cell has swallowed the rest of the text. */
export function csvHasOpenQuote(text: string): boolean {
  return readCsv(text).open;
}

function readCsv(text: string): { rows: string[][]; open: boolean } {
  const input = text.replace(/^\uFEFF/, '');
  const firstLine = /^[^\r\n]*/.exec(input)![0];
  let separator = ',';
  for (const mark of [';', '\t'])
    if (firstLine.split(mark).length > firstLine.split(separator).length) separator = mark;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (input[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === separator) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return { rows, open: quoted };
}

/**
 * One cell of an exported CSV. Text starting with = + - @ gets a leading apostrophe, so a spreadsheet
 * shows it instead of running it as a formula.
 */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
