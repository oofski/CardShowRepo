import { describe, expect, it } from 'vitest';

import { HttpError } from '../src/errors.ts';
import { headerKey, looksLikeDate, readCents, readSpreadsheet } from '../src/spreadsheet.ts';

const NAMES = new Map(
  ['Player', 'Year', 'Price', 'Card #', 'Grade'].map((name) => [headerKey(name), name]),
);
const read = (file: string | Buffer, maxRows = 100, maxColumns = 300) =>
  readSpreadsheet(typeof file === 'string' ? Buffer.from(file) : file, NAMES, {
    maxRows,
    maxColumns,
  });
const cellsOf = (file: string | Buffer) => read(file).rows.map((row) => row.cells);
function problemOf(file: string | Buffer, maxRows?: number): unknown {
  try {
    read(file, maxRows);
  } catch (error) {
    if (error instanceof HttpError) return error.details;
    throw error;
  }
  return 'no problem';
}
const ACUNA = [{ Player: 'Ronald Acuña', Year: '2018' }];

describe('reading a file', () => {
  it.each<[string, string | Buffer, string]>([
    ['UTF-8', 'Player,Year\nRonald Acuña,2018', 'utf-8'],
    ['UTF-8 with a mark', '\uFEFFPlayer,Year\r\nRonald Acuña,2018\r\n', 'utf-8'],
    ['Windows', Buffer.from('Player,Year\r\nRonald Acuña,2018', 'latin1'), 'windows-1252'],
    [
      'Unicode Text',
      Buffer.from('\uFEFFPlayer\tYear\r\nRonald Acuña\t2018', 'utf16le'),
      'utf-16le',
    ],
    ['semicolons', 'sep=;\nPlayer;Year\nRonald Acuña;2018', 'utf-8'],
    ['an old Mac', 'Player,Year\rRonald Acuña,2018', 'utf-8'],
  ])('understands %s', (_, file, encoding) => {
    expect(read(file).encoding).toBe(encoding);
    expect(cellsOf(file)).toEqual(ACUNA);
  });

  it('finds the header under a title, and names what it leaves out', () => {
    const table = read(
      'My cards,,\n\nPlayer,Colour of the box,YEAR\nMike Trout,red,2011\n,,\n"Ohtani, ""Sho""\nTime",,2018',
    );
    expect(table).toMatchObject({ ignoredColumns: ['Colour of the box'], skippedRows: 2 });
    expect(table.rows).toEqual([
      { row: 4, cells: { Player: 'Mike Trout', Year: '2011' } },
      { row: 6, cells: { Player: 'Ohtani, "Sho"\nTime', Year: '2018' } },
    ]);
  });

  it.each<[string, string | Buffer, unknown]>([
    ['an Excel file', Buffer.from([0x50, 0x4b, 3, 4, 0]), 'excel_file'],
    ['a picture', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), 'not_text'],
    [
      'a damaged UTF-8 file',
      Buffer.concat([Buffer.from('\uFEFFPlayer\n'), Buffer.from([0xf1])]),
      'not_text',
    ],
    ['nothing', ' \n', 'empty'],
    ['a file without our columns', 'a,b\n1,2', 'no_header'],
  ])('refuses %s', (_, file, issue) => {
    expect(problemOf(file)).toEqual([{ path: '/file', issue }]);
  });

  it('names the row where a file can be read in two ways', () => {
    // $1,234 would become $1, and "Jordan, Michael" would move every cell after it.
    const comma = 'Player,Price\nMike Trout,$5\nJordan,$1,234';
    expect(problemOf(comma)).toEqual([{ path: '/rows/3', issue: 'too_many_cells' }]);
    const quote = 'Player,Price\n"Larry" Bird,5\nMike Trout,6';
    expect(problemOf(quote)).toEqual([{ path: '/rows/2', issue: 'wrong_quote' }]);
    const twice = 'Player,Card #,card_number\nx,1,2';
    expect(problemOf(twice)).toEqual([{ path: '/rows/1/Card #', issue: 'duplicate_column' }]);
    expect(problemOf('Player\na\nb\nc', 2)).toEqual([{ path: '/file', issue: 'too_many_rows' }]);
  });

  it.each([
    ['the last column empty', 'Player,Year,Price,Grade,Notes\nMickey Mantle,1952,$1,234,,'],
    ['the player last', 'Year,Price,Player\n1989,50,Ken Griffey, Jr.'],
    ['room behind the header', 'Player,Price,,\nMickey Mantle,$1,234,'],
  ])('notices a comma without quotes with %s', (_, file) => {
    expect(problemOf(file)).toEqual([{ path: '/rows/2', issue: 'too_many_cells' }]);
  });

  it('takes no other currency from a header', () => {
    for (const header of ['Price (€)', 'Price £']) {
      const names = new Map([[headerKey(header), 'Price']]);
      const file = Buffer.from(`${header}\n100`);
      expect(() => readSpreadsheet(file, names, { maxRows: 10, maxColumns: 10 })).toThrow(
        HttpError,
      );
    }
    expect(read('Player,Price ($)\nMike Trout,5').ignoredColumns).toEqual([]);
  });

  it('names a column without a header when there is something in it', () => {
    const table = read(',Player,,Price\n1,Mike Trout,500,300\n2,Aaron Judge,,');
    expect(table.ignoredColumns).toEqual(['column A', 'column C']);
  });

  it('takes away what programs put around a text', () => {
    const file = ['Player,Card #', '\u00a0Mike Trout\u200b ,"=""001""' + '"'].join('\n');
    expect(cellsOf(file)).toEqual([{ Player: 'Mike Trout', 'Card #': '001' }]);
  });

  it('reads a table with 300 columns and no wider one', () => {
    const table = (width: number) =>
      `Player${',x'.repeat(width - 2)},Year\nMike Trout${','.repeat(width - 1)}2011`;
    expect(cellsOf(table(300))).toEqual([{ Player: 'Mike Trout', Year: '2011' }]);
    const tooWide = [{ path: '/file', issue: 'too_many_columns' }];
    expect(problemOf(table(301))).toEqual(tooWide);
    expect(problemOf(table(301).replaceAll(',', ';'))).toEqual(tooWide);
    // A wide line above it is only a title.
    expect(cellsOf(`My cards${','.repeat(301)}\nPlayer\nMike Trout`)).toEqual([
      { Player: 'Mike Trout' },
    ]);
  });

  it('leaves out empty lines, and stops when there are far more of them than cards may be', () => {
    expect(cellsOf(`Player\nMike Trout${'\n'.repeat(398)}`)).toEqual([{ Player: 'Mike Trout' }]);
    const tooLong = [{ path: '/file', issue: 'too_many_rows' }];
    expect(problemOf(`Player\nMike Trout${'\n'.repeat(399)}`)).toEqual(tooLong);
    expect(problemOf(`Player\n"Mike Trout"${'\n'.repeat(399)}`)).toEqual(tooLong);
  });

  it('refuses 400,000 columns and two million lines at once, before it looks at the rows', () => {
    const start = performance.now();
    const wide = `Player,Year${','.repeat(400_000)}\n${'x\n'.repeat(5_000)}`;
    expect(problemOf(wide, 5_000)).toEqual([{ path: '/file', issue: 'too_many_columns' }]);
    expect(performance.now() - start).toBeLessThan(500);
    const long = `Player\n${'\n'.repeat(2_000_000)}`;
    expect(problemOf(long, 5_000)).toEqual([{ path: '/file', issue: 'too_many_rows' }]);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it('is quick with a file that is made to be slow', () => {
    const start = performance.now();
    problemOf(`${' '.repeat(1_000_000)}-,Player\n`);
    readCents(`1${' '.repeat(1_000_000)}1`);
    looksLikeDate(' '.repeat(1_000_000));
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe('an amount', () => {
  it.each([
    ['$1,234.50', 123_450],
    ['1234.5', 123_450],
    ['1.234,50', 123_450],
    ['1 234,50 $', 123_450],
    ["1'234.50", 123_450],
    ['US$ 12', 1_200],
    ['12,34', 1_234],
    ['1,234', 123_400],
    ['.99', 99],
    ['0', 0],
    ['19.99', 1_999], // 19.99 * 100 is 1998.9999999999998
  ])('%j is %i cents', (text, cents) => {
    expect(readCents(text)).toBe(cents);
  });

  it.each(['1.234', '1,234.567', '-5', '(5)', '€12', '5 10', '1e3', 'N/A', '$', ''])(
    '%j is not a clear amount',
    (text) => {
      expect(readCents(text)).toBeUndefined();
    },
  );
});

it('notices a card number that Excel has turned into a date', () => {
  for (const text of ['25-Oct', 'Dec-99', '10/25/2025', '25.10.2025', '2025-10-25 00:00:00'])
    expect(looksLikeDate(text)).toBe(true);
  for (const text of ['MAYS-24', 'Marvel-12', 'BCP-12', '10-25', 'RC-JD'])
    expect(looksLikeDate(text)).toBe(false);
});
