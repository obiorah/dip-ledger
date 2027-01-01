// SET-08, NFR-03: the reader of .xlsx files, on files as spreadsheets write them and on files that no spreadsheet writes.
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readRows, UnreadableFile } from '../../src/setup/spreadsheet.js';

describe('NFR-03 reading a spreadsheet', () => {
  const book = (sheet: string, strings = '') =>
    zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/sharedStrings.xml': strToU8(`<sst>${strings}</sst>`),
      'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${sheet}</sheetData></worksheet>`),
    });

  it('SET-08 reads text in parts, leaves out how it is pronounced, and keeps empty rows and cells', () => {
    const strings =
      '<si><t>Peak</t></si><si><r><t>Mi</t></r><r><t xml:space="preserve">lk </t></r>' +
      '<rPh sb="0" eb="1"><t>spoken</t></rPh><phoneticPr/></si>';
    const sheet =
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"/><c r="C1" t="s"><v>1</v></c></row>' +
      '<row r="2"/><row r="4"><c r="B4"><f>1+1</f><v>2</v></c><c t="b"><v>1</v></c></row>';
    expect(readRows(book(sheet, strings))).toEqual([
      ['Peak', '', 'Milk '],
      [],
      [],
      ['', '2', 'Yes'],
    ]);
  });

  it('NFR-03 a sheet with elements that are never closed is read in no time', () => {
    const started = performance.now();
    for (const part of ['<row>', '<row ', '<c>', '<si>'])
      readRows(book(part.repeat(2_000_000), part.repeat(2_000_000)));
    readRows(book(`<row>${'<c t="inlineStr"><is><rPh>'.repeat(300_000)}</row>`));
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('NFR-03 refuses more cells or text than any catalogue has', () => {
    const wide = Array.from(
      { length: 2000 },
      (_, i) => `<row r="${i + 1}"><c r="ALL${i + 1}"/></row>`,
    );
    expect(() => readRows(book(wide.join('')))).toThrow(UnreadableFile);
    const same = '<row><c t="s"><v>0</v></c></row>'.repeat(1000);
    expect(() => readRows(book(same, `<si><t>${'a'.repeat(100_000)}</t></si>`))).toThrow(
      UnreadableFile,
    );
  });
});
