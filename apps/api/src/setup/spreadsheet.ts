import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { parseCsv } from '@dip-ledger/domain';

// SET-08: reading an .xlsx or .csv as rows of text, and writing the .xlsx template. An .xlsx is a zip of
// XML files; only the text of the first sheet is needed, so a small reader does it.

/** The file can't be read at all; the message is for the person who chose it. */
export class UnreadableFile extends Error {}

/** Unpacked size allowed, so a small zip can't fill the memory. */
const MAX_UNPACKED = 60_000_000;
const MAX_COLUMNS = 1000;
const MAX_ROWS = 100_000;

export function readRows(file: Uint8Array): string[][] {
  if (file.length === 0) throw new UnreadableFile('The file is empty.');
  if (file[0] === 0x50 && file[1] === 0x4b) return readXlsx(file);
  // The old .xls format, and anything else that is not text.
  if (file.includes(0)) throw new UnreadableFile('Use an Excel (.xlsx) or CSV file.');
  return parseCsv(new TextDecoder('utf-8').decode(file));
}

function readXlsx(file: Uint8Array): string[][] {
  let unpacked = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(file, {
      filter: ({ name, originalSize }) => {
        if (!/^xl\/(workbook\.xml|sharedStrings\.xml|_rels\/|worksheets\/[^/]+\.xml)/.test(name))
          return false;
        unpacked += originalSize;
        if (unpacked > MAX_UNPACKED) throw new UnreadableFile('The file is too large.');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof UnreadableFile) throw error;
    throw new UnreadableFile('This Excel file is damaged. Save it again and retry.');
  }
  // Some programs prefix every element (<x:row>).
  const xml = (name: string) =>
    files[name] ? strFromU8(files[name]).replace(/<(\/?)[A-Za-z]\w*:/g, '<$1') : '';

  const sheetId = /<sheet\b[^>]*?\sr:id="([^"]+)"/.exec(
    strFromU8(files['xl/workbook.xml'] ?? new Uint8Array()),
  )?.[1];
  const target = [...xml('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)]
    .map(([tag]) => ({ id: attribute(tag, 'Id'), target: attribute(tag, 'Target') }))
    .find((relation) => relation.id === sheetId)?.target;
  const path = target?.startsWith('/')
    ? target.slice(1)
    : `xl/${target ?? 'worksheets/sheet1.xml'}`;
  const sheet = xml(path);
  if (sheet === '') throw new UnreadableFile('This Excel file has no sheet to read.');

  const shared = [...xml('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(
    (match) => textOf(match[1]!),
  );
  const rows: string[][] = [];
  for (const [, rowAttributes, body] of sheet.matchAll(
    /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g,
  )) {
    // Empty rows are left out of the file, so the row's own number keeps its place.
    const number = Number(attribute(rowAttributes!, 'r') ?? rows.length + 1);
    if (!(number >= 1 && number <= MAX_ROWS))
      throw new UnreadableFile('The file has too many rows.');
    while (rows.length < number) rows.push([]);
    const row = rows[number - 1]!;
    for (const [, attributes, cell] of (body ?? '').matchAll(
      /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      const column = columnIndex(attribute(attributes!, 'r')) ?? row.length;
      if (column >= MAX_COLUMNS) throw new UnreadableFile('The file has too many columns.');
      while (row.length < column) row.push('');
      row[column] = cellText(attribute(attributes!, 't'), cell ?? '', shared);
    }
  }
  return rows;
}

function cellText(type: string | undefined, cell: string, shared: string[]): string {
  if (type === 'inlineStr') return textOf(cell);
  const value = decode(/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cell)?.[1] ?? '');
  if (type === 's') return shared[Number(value)] ?? '';
  if (type === 'b') return value === '1' ? 'Yes' : 'No';
  if (type === 'str' || type === 'e' || type === 'd') return value;
  return value === '' ? '' : plainNumber(value);
}

/** A number as the spreadsheet shows it: 15 digits, never 6.0012E+12 or 12.300000000000001. */
export function plainNumber(value: string): string {
  if (/^-?\d{1,15}$/.test(value)) return value;
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(Number(value).toExponential(14));
  if (!match) return value;
  const exponent = Number(match[4]);
  if (Math.abs(exponent) > 30) return value;
  const all = match[2]! + match[3]!;
  const whole = exponent < 0 ? '0' : all.slice(0, exponent + 1).padEnd(exponent + 1, '0');
  const fraction = (
    exponent < 0 ? '0'.repeat(-exponent - 1) + all : all.slice(exponent + 1)
  ).replace(/0+$/, '');
  return `${match[1]}${whole}${fraction ? `.${fraction}` : ''}`;
}

const textOf = (xml: string) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)]
    .map((match) => decode(match[1] ?? ''))
    .join('');

function attribute(tag: string, name: string): string | undefined {
  const value = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1];
  return value === undefined ? undefined : decode(value);
}

/** "AB12" → 27. */
function columnIndex(reference: string | undefined): number | undefined {
  const letters = /^[A-Z]{1,3}/.exec(reference ?? '')?.[0];
  if (!letters) return undefined;
  return [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text: string) =>
  text.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi,
    (whole, hex?: string, dec?: string, name?: string) => {
      if (name) return ENTITIES[name] ?? whole;
      const point = hex ? Number.parseInt(hex, 16) : Number(dec);
      return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    },
  );
const encode = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export interface SheetToWrite {
  name: string;
  rows: string[][];
  /** Column width in characters. */
  width: number;
}

/**
 * An .xlsx whose cells are all formatted as text, so a spreadsheet keeps a long barcode as typed instead
 * of turning it into a number. The first row of each sheet is bold.
 */
export function writeXlsx(sheets: SheetToWrite[]): Uint8Array {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packageNs = 'http://schemas.openxmlformats.org/package/2006';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const files: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="${packageNs}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${mime}.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${packageNs}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${office}"><sheets>${sheets.map((sheet, i) => `<sheet name="${encode(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageNs}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${office}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${office}/styles" Target="styles.xml"/></Relationships>`,
    // numFmtId 49 is "text".
    'xl/styles.xml': `<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf numFmtId="49" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" applyNumberFormat="1" applyFont="1"/></cellXfs></styleSheet>`,
  };
  sheets.forEach((sheet, i) => {
    const columns = Math.max(1, ...sheet.rows.map((row) => row.length));
    const rows = sheet.rows.map(
      (row, r) =>
        `<row r="${r + 1}">${row.map((cell) => `<c s="${r === 0 ? 2 : 1}" t="inlineStr"><is><t xml:space="preserve">${encode(cell)}</t></is></c>`).join('')}</row>`,
    );
    files[`xl/worksheets/sheet${i + 1}.xml`] =
      `<worksheet xmlns="${main}"><cols><col min="1" max="${columns}" width="${sheet.width}" style="1" customWidth="1"/></cols><sheetData>${rows.join('')}</sheetData></worksheet>`;
  });
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(head + text)])),
  );
}
