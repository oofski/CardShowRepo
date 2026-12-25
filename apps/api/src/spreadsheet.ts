import Papa from 'papaparse';

import { HttpError } from './errors.ts';

type FileProblem =
  | 'excel_file'
  | 'not_text'
  | 'empty'
  | 'no_header'
  | 'duplicate_column'
  | 'wrong_quote'
  | 'too_many_cells'
  | 'too_many_rows';

/** row is the number that a spreadsheet program shows. */
function wrongFile(issue: FileProblem, row?: number): HttpError {
  const path = row === undefined ? '/file' : `/rows/${row}`;
  return new HttpError(400, 'invalid_file', 'This file cannot be read', [{ path, issue }]);
}

export interface SpreadsheetRow<Column extends string> {
  row: number;
  /** Trimmed. An empty cell is left out. */
  cells: Partial<Record<Column, string>>;
}
export interface Spreadsheet<Column extends string> {
  /** With windows-1252 the letters with accents can be wrong, so show some names to the person. */
  encoding: string;
  /** Headers that mean nothing to us. What is below them is not imported. */
  ignoredColumns: string[];
  /** Rows above the header. */
  skippedRows: number;
  rows: SpreadsheetRow<Column>[];
}

const startsWith = (bytes: Uint8Array, ...prefix: number[]) =>
  prefix.every((byte, index) => bytes[index] === byte);

/** Excel saves "CSV UTF-8" with a mark, "Unicode Text" as UTF-16, and plain "CSV" as windows-1252. */
function decode(bytes: Uint8Array): { text: string; encoding: string } {
  // .xlsx and .xls
  if (startsWith(bytes, 0x50, 0x4b, 0x03, 0x04) || startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0)) {
    throw wrongFile('excel_file');
  }
  const mark = startsWith(bytes, 0xff, 0xfe)
    ? 'utf-16le'
    : startsWith(bytes, 0xfe, 0xff)
      ? 'utf-16be'
      : startsWith(bytes, 0xef, 0xbb, 0xbf)
        ? 'utf-8'
        : undefined;
  let encoding = mark ?? 'utf-8';
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    if (mark !== undefined) throw wrongFile('not_text');
    encoding = 'windows-1252';
    text = new TextDecoder(encoding).decode(bytes);
  }
  if (text.includes('\0')) throw wrongFile('not_text');
  return { text, encoding };
}

/** "Card #", "card_number" and eBay's "CD:Grade - (ID: 27502)" lose what is only spelling. */
export function headerKey(header: string): string {
  if (header.length > 100) return ''; // the second pattern takes very long on a long run of spaces
  return header
    .replace(/^\s*\*?\s*(?:CDA?:|C:)?/, '')
    .replace(/\s*-\s*\(ID:\s*\d+\)\s*$/i, '')
    .replaceAll('#', ' number ')
    .normalize('NFKD')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/g, '')
    .replace(/(?:number){2,}/, 'number');
}

const SEPARATORS = [',', ';', '\t', '|'];
/** Some exports start with a title. */
const HEADER_SEARCH_ROWS = 10;

/**
 * Reads a CSV file, or cells that were copied from a spreadsheet. The names say which headers mean which
 * column. Refuses a file that could be read in two ways, because a shifted cell can turn into a price.
 */
export function readSpreadsheet<Column extends string>(
  file: Uint8Array,
  names: ReadonlyMap<string, Column>,
  maxRows: number,
): Spreadsheet<Column> {
  const { text: raw, encoding } = decode(file);
  // The parser expects one kind of line break in a file. Excel hides a first line such as "sep=;".
  const text = raw.replaceAll(/\r\n?/g, '\n').replace(/^sep=.\n/i, '');
  if (text.trim() === '') throw wrongFile('empty');

  // The header is the first row with the most names that we know.
  let best = { score: 0, separator: ',', index: 0 };
  for (const separator of SEPARATORS) {
    const start = Papa.parse<string[]>(text, {
      delimiter: separator,
      newline: '\n',
      preview: HEADER_SEARCH_ROWS,
    });
    for (const [index, cells] of start.data.entries()) {
      const score = cells.filter((cell) => names.has(headerKey(cell))).length;
      if (score > best.score) best = { score, separator, index };
    }
  }
  if (best.score === 0) throw wrongFile('no_header');

  const { data, errors } = Papa.parse<string[]>(text, { delimiter: best.separator, newline: '\n' });
  // After a wrong quotation mark the rest of the file sits in one cell.
  const quote = errors.find((error) => error.type === 'Quotes');
  if (quote !== undefined) throw wrongFile('wrong_quote', (quote.row ?? 0) + 1);

  const header = data[best.index] ?? [];
  const columns = new Map<Column, number>();
  const ignoredColumns: string[] = [];
  for (const [index, cell] of header.entries()) {
    const column = names.get(headerKey(cell));
    if (column === undefined) {
      if (cell.trim() !== '') ignoredColumns.push(cell.trim().slice(0, 100));
    } else if (columns.has(column)) throw wrongFile('duplicate_column', best.index + 1);
    else columns.set(column, index);
  }

  const rows: SpreadsheetRow<Column>[] = [];
  for (const [index, line] of data.entries()) {
    if (index <= best.index || line.every((cell) => cell.trim() === '')) continue;
    if (rows.length === maxRows) throw wrongFile('too_many_rows');
    // A comma without quotes moves everything after it: $1,234 becomes $1.
    if (line.slice(header.length).some((cell) => cell.trim() !== '')) {
      throw wrongFile('too_many_cells', index + 1);
    }
    const cells: Partial<Record<Column, string>> = {};
    for (const [column, position] of columns) {
      const value = line[position]?.trim();
      if (value !== undefined && value !== '') cells[column] = value;
    }
    rows.push({ row: index + 1, cells });
  }
  return { encoding, ignoredColumns, skippedRows: best.index, rows };
}

/**
 * An amount in dollars as whole cents, without floating point. undefined = not one clear amount: 1.234
 * can be a thousand or a dollar, and another currency is not ours to convert.
 */
export function readCents(text: string): number | undefined {
  let amount = text.trim().replace(/^(?:USD?\s*)?\$\s*|^USD\s*|\s*(?:USD|\$)$/gi, '');
  // Spaces and apostrophes only count between groups of three digits.
  amount = amount.replaceAll(/(?<=\d)[ \u00a0\u202f'](?=\d{3}(?!\d))/g, '');
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$|^\d+,\d{1,2}$/.test(amount)) {
    amount = amount.replaceAll('.', '').replace(',', '.'); // 1.234,50
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{0,2})?$/.test(amount)) {
    amount = amount.replaceAll(',', ''); // 1,234.50
  }
  const [, dollars, cents = ''] = /^(\d{0,9})(?:\.(\d{0,2}))?$/.exec(amount) ?? [];
  if (dollars === undefined || dollars + cents === '') return undefined;
  return Number(dollars) * 100 + Number(cents.padEnd(2, '0'));
}

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)';
const DATE = new RegExp(
  `^\\d{1,2}[- ]${MONTH}(?:[- ]\\d{2,4})?$|^${MONTH}[- ]\\d{2,4}$|^\\d{1,2}/\\d{1,2}/\\d{2,4}$`,
  'i',
);
/** Excel turns the card number 10-25 into 25-Oct. But MAR-10 can be real, so this only warns. */
export const looksLikeDate = (text: string): boolean => DATE.test(text.trim());
