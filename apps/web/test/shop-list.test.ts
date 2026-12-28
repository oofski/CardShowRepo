import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import type { Answer } from '../src/api/call.ts';
import {
  fileText,
  lacksSport,
  mistakeLines,
  mistakesOf,
  rowsText,
  warningLines,
} from '../src/screens/shop/cells.ts';
import { hasShips, namesWithAccents, readList } from '../src/screens/shop/list-file.ts';
import problems from '../src/text/problems.json';
import { API } from './api-document.ts';

const LIST = 'Player,Price\nJosé Ramírez,45\n';
const wide = (text: string) => Buffer.from(`\ufeff${text}`, 'utf16le');

test.each([
  ['CSV UTF-8 of Excel', Buffer.from(`\ufeff${LIST}`), false],
  ['UTF-8 without a mark', Buffer.from(LIST), false],
  ['Unicode Text of Excel', wide(LIST), false],
  ['the same from a Mac', wide(LIST).swap16(), false],
  ['plain CSV of Excel', Buffer.from(LIST, 'latin1'), true],
])('reads %s', async (_name, bytes, isGuessed) => {
  expect(await readList(new Blob([bytes]))).toEqual({ text: LIST, isGuessed });
});

test.each([
  ['an .xlsx', Buffer.from('PK\u0003\u0004 and more'), 'excel_file'],
  ['an .xls', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1]), 'excel_file'],
  ['a photo', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a]), 'not_text'],
])('knows %s on the phone already', async (_name, bytes, problem) => {
  expect(await readList(new Blob([bytes]))).toEqual({ problem });
});

test('does not read what no phone can hold, or what it does not get', async () => {
  const large = Object.defineProperty(new Blob(['Player,Price']), 'size', { value: 2.5e9 });
  expect(await readList(large)).toEqual({ problem: 'too_many_rows' });
  const gone = new Blob([LIST]);
  gone.slice = () => {
    throw new DOMException('Not there', 'NotReadableError');
  };
  expect(await readList(gone)).toEqual({ problem: 'unreadable' });
});

test('every list that the API takes is small enough for the phone, also with wide letters', async () => {
  const limits = readFileSync(
    new URL('../../../packages/config/src/business.ts', import.meta.url),
    'utf8',
  );
  const megabytes = Number(/importBytes: (\d+) \* 1024 \* 1024,/.exec(limits)?.[1]);
  const longest = 'a'.repeat(megabytes * 1024 * 1024);
  expect(await readList(new Blob([wide(longest)]))).toEqual({ text: longest, isGuessed: false });
});

test('shows a few names whose letters can be wrong', () => {
  expect(namesWithAccents(`${LIST}"José Ramírez",1\nLuka Dončić;2\nPlain,3`)).toEqual([
    'José Ramírez',
    'Luka Dončić',
  ]);
  expect(namesWithAccents('Player,Price\nPlain,45')).toEqual([]);
  expect(namesWithAccents('a,'.repeat(1_000_000))).toEqual([]); // at once, also in a large list
});

test.each([
  ['Player,Ships,Price\nA,yes,1', true],
  ['My cards\nPlayer\t SHIPS \tPrice', true],
  ['"Player";"Ships"', true],
  ['Player,Shipping,Price\nShips Ahoy,5,1', false],
  ['Player,Price\nA,1', false],
])('whether a list has the column Ships: %j', (text, has) => {
  expect(hasShips(text)).toBe(has);
});

test.each([
  [[14], 'Row 14'],
  [[2, 3], 'Rows 2, 3'],
  [[2, 3, 4, 7, 9, 10], 'Rows 2 to 4, 7, 9, 10'],
  [[2, 4, 6, 8, 10, 12, 14, 16, 18, 20], 'Rows 2, 4, 6, 8, 10, 12, 14, 16 and 2 more'],
])('names the rows %j', (rows, text) => {
  expect(rowsText(rows)).toBe(text);
});

test('says where each mistake is, and the same one only once', () => {
  expect(
    mistakeLines([
      { path: '/rows/14/priceCents', issue: 'not_an_amount' },
      { path: '/rows/14/card/brand', issue: 'required' },
      { path: '/rows/15/card/brand', issue: 'required' },
      { path: '/rows/16/card/brand', issue: 'required' },
      { path: '/rows/17/card', issue: 'required' },
      { path: '/rows/18/card/player', issue: 'other_player', known: 'Marcus Vale (row 3)' },
      { path: '/rows/19/quantity', issue: 'too_small' },
      { path: '/rows/20/quantity', issue: 'one_copy_only' },
      { path: '/rows/21/card/isRookie', issue: 'invalid_type' },
      { path: '/rows/22/player', issue: 'too_big' },
      { path: '/rows/23/costCents', issue: 'too_big' },
      { path: '/rows/24/slab/grade', issue: 'not_a_grade' },
      { path: '/rows/25/slab', issue: 'only_for_cards' },
    ]),
  ).toEqual([
    'Row 14, Price: This is not a price. Write 45 or 45.50.',
    'Rows 14 to 16, Brand: This cell is empty.',
    'Row 17: This row does not say which card it is.',
    'Row 18, Player: The catalog has Marcus Vale (row 3) under this number.',
    'Row 19, Quantity: Write how many you have, as a whole number.',
    'Row 20, Quantity: A slab or a card with a serial number exists once. Write 1.',
    'Row 21, Rookie: Write yes or no.',
    'Row 22, Player: This is too long.',
    'Row 23, Cost: This is more than $10,000,000.',
    'Row 24, Grade: This grader has no such grade.',
    'Row 25, Grader: A sealed box does not have this.',
  ]);
});

test('every column that the API reads has its heading, and every mistake in a cell its text', () => {
  const [, columns = ''] =
    /in any order: ([^.]+)\./.exec(API.routes['POST /v1/items/import']?.description ?? '') ?? [];
  const source = readFileSync(new URL('../../api/src/import-rows.ts', import.meta.url), 'utf8');
  const [, listed = ''] = /export const COLUMNS = \{(.*?)\n\} as const/s.exec(source) ?? [];
  // A mistake or a warning can name a column as the API calls it inside.
  const names = [...listed.matchAll(/^ {2}(\w+): \[/gm)].map(([, name]) => name ?? '');
  const headings = names.map(
    (name) =>
      /^Row 2, ([^:]+):/.exec(
        mistakeLines([{ path: `/rows/2/${name}`, issue: 'formula_error' }])[0] ?? '',
      )?.[1],
  );
  expect(headings).toEqual(columns.split(', '));

  const issues = [...source.matchAll(/issue: '(\w+)'/g)].map(([, issue]) => issue ?? '');
  expect(issues.length).toBeGreaterThan(5);
  for (const issue of [...issues, ...Object.keys(problems.cells)]) {
    const [line] = mistakeLines([{ path: '/rows/2/card/year', issue, known: 'X' }]);
    expect(line).not.toContain('Please check this.');
    expect(line).not.toContain('{');
  }
});

test('each mistake of the API keeps its own text in the column where the API finds it', () => {
  // A word that is neither yes nor no is only one of the things that can be wrong with such a column.
  const found = ['import-rows.ts', 'imports.ts', 'catalog.ts', 'products.ts'].flatMap((file) => {
    const text = readFileSync(new URL(`../../api/src/${file}`, import.meta.url), 'utf8');
    return [...text.matchAll(/path: ['`]([^'`]+)['`],\s*issue: '(\w+)'/g)];
  });
  const names: Record<string, string[]> = {
    '${flag}': ['isAutograph', 'isRookie'],
    '${column}': ['autograph', 'rookie', 'ships', 'quantity', 'price'],
  };
  const pairs = found.flatMap(([, path = '', issue = '']) => {
    const [gap] = /\$\{\w+\}/.exec(path) ?? [];
    const all = gap === undefined ? [''] : (names[gap] ?? []);
    return all.map((name) => ({ path: path.replace(gap ?? '', name), issue }));
  });
  expect(pairs).toContainEqual({ path: '/card/isAutograph', issue: 'contradicts_row' });
  expect(pairs.length).toBeGreaterThan(20);
  const texts: Record<string, unknown> = { ...problems.fields, ...problems.cells };
  for (const { path, issue } of pairs) {
    if (path === '/card' || path === '/file' || issue === 'too_big') continue; // see the tests around this one
    const [text = ''] = String(texts[issue]).split('{');
    expect(mistakeLines([{ path: `/rows/2${path}`, issue, known: 'X' }])[0]).toContain(text);
  }
});

test('the id of a card that we know is no mistake of its own', () => {
  const id = crypto.randomUUID();
  expect(
    mistakesOf([
      { path: '/rows/2/card/player', issue: 'other_player', known: 'Ty Reed' },
      { path: '/rows/2/cardId', issue: id },
      { path: '/rows/3/sealedProduct/upc', issue: 'other_product', known: 'A box' },
      { path: '/rows/3/sealedProductId', issue: id },
      { path: '/rows/4/cardId', issue: 'not_found' },
      { path: '/rows/5/cardId', issue: 'invalid_format' },
    ]).map(({ path }) => path),
  ).toEqual([
    '/rows/2/card/player',
    '/rows/3/sealedProduct/upc',
    '/rows/4/cardId',
    '/rows/5/cardId',
  ]);
});

test('a box has the name of its kind, and not the word of the API', () => {
  const known = '2001 Upper Deck Golf (hobby_box) (row 3)';
  expect(
    mistakeLines([{ path: '/rows/4/sealedProduct/upc', issue: 'other_product', known }]),
  ).toEqual([
    'Row 4, UPC: The catalog has 2001 Upper Deck Golf (Hobby box) (row 3) under this barcode.',
  ]);
  expect(
    warningLines([{ row: 5, column: 'product', issue: 'known_by_another_name', known }]),
  ).toEqual(['Row 5, Product: We know this card as 2001 Upper Deck Golf (Hobby box) (row 3).']);
});

test('a doubt says what the row becomes, where that is known', () => {
  const warnings: Answer<'POST /v1/items/import'>['warnings'] = [
    { row: 3, column: 'cardNumber', issue: 'looks_like_a_date' },
    { row: 4, column: 'upc', issue: 'zero_restored' },
    { row: 5, column: 'product', issue: 'known_by_another_name', known: '2024 Topps Chrome' },
    { row: 6, column: 'condition', issue: 'maybe_graded' },
    { row: 7, column: 'condition', issue: 'maybe_graded' },
  ];
  expect(warningLines(warnings)).toEqual([
    'Row 3, Card Number: Excel may have turned this number into a date. Look at it again.',
    'Row 4, UPC: We added a zero that Excel had taken away in front.',
    'Row 5, Product: We know this card as 2024 Topps Chrome.',
    'Rows 6, 7, Condition: This looks like a slab, but there is no grader.',
  ]);
});

test('says why a file cannot be read, with the place', () => {
  expect(fileText({ path: '/rows/3', issue: 'wrong_quote' })).toBe(
    'There is a quote mark too many in row 3.',
  );
  expect(fileText({ path: '/rows/1/price', issue: 'duplicate_column' })).toBe(
    'The column Price is there twice. Delete one.',
  );
  for (const issue of Object.keys(problems.file)) {
    expect(fileText({ path: '/rows/1/price', issue })).not.toMatch(/\{|Please check/);
  }
});

test('sees that a list does not name the sport', () => {
  const at = (path: string, issue = 'required') => [{ path, issue }];
  expect(lacksSport(at('/rows/2/card/sport'))).toBe(true);
  expect(lacksSport(at('/rows/2/sealedProduct/sport'))).toBe(true);
  expect(lacksSport(at('/rows/2/card/sport', 'invalid_value'))).toBe(false);
  expect(lacksSport(at('/rows/2/card/brand'))).toBe(false);
});
