import type { Answer, ApiError } from '../../api/call.ts';
import { issueText, otherText } from '../../api/refusals.ts';
import { BOX_NAMES } from '../../text/card-name.ts';
import problems from '../../text/problems.json';

type Mistake = NonNullable<ApiError['details']>[number];
type Warning = Answer<'POST /v1/items/import'>['warnings'][number];

/** The heading of the column, by the last part of the path that the API gives. */
const COLUMNS: Record<string, string> = {
  cardId: 'Card ID',
  sealedProductId: 'Sealed Product ID',
  sport: 'Sport',
  brand: 'Brand',
  year: 'Year',
  set: 'Set',
  setName: 'Set',
  insert: 'Insert',
  insertName: 'Insert',
  cardNumber: 'Card Number',
  player: 'Player',
  variation: 'Variation',
  parallel: 'Parallel',
  makerCode: 'Maker Code',
  autograph: 'Autograph',
  isAutograph: 'Autograph',
  rookie: 'Rookie',
  isRookie: 'Rookie',
  flags: 'Flags',
  serial: 'Serial',
  printRun: 'Print Run',
  slab: 'Grader',
  grader: 'Grader',
  grade: 'Grade',
  certNumber: 'Cert Number',
  condition: 'Condition',
  upc: 'UPC',
  product: 'Product',
  sealedProduct: 'Product',
  name: 'Product',
  boxType: 'Box Type',
  price: 'Price',
  priceCents: 'Price',
  cost: 'Cost',
  costCents: 'Cost',
  quantity: 'Quantity',
  ships: 'Ships',
};
/** With the wrong type in one of these the API only says that. */
const TYPES: Record<string, string> = {
  isAutograph: 'yes_or_no',
  isRookie: 'yes_or_no',
  ships: 'yes_or_no',
  quantity: 'whole_number',
};

/** "2001 Upper Deck Golf (hobby_box)" has the word of the API for the kind of box. */
const plainName = (known: string | undefined) =>
  known?.replace(/\((\w+)\)/, (whole, kind: string) => {
    const name = Object.entries(BOX_NAMES).find(([one]) => one === kind)?.[1];
    return name === undefined ? whole : `(${name})`;
  });

function mistakeText(name: string, issue: string, known: string | undefined): string {
  if (name === 'card') return otherText('cells', 'no_card');
  if (issue in problems.cells) return otherText('cells', issue, { known: plainName(known) });
  const type = TYPES[name];
  if (type !== undefined) return otherText('cells', type);
  if (issue === 'too_big' && !name.endsWith('Cents')) return otherText('cells', 'field_too_big');
  return issueText(`/${name}`, issue);
}

const MOST_ROWS = 8;

/** Row 14. Rows 2 to 201. Rows 3, 5, 9 */
export function rowsText(rows: readonly number[]): string {
  const ranges: [from: number, to: number][] = [];
  for (const row of rows) {
    const last = ranges.at(-1);
    if (last?.[1] === row - 1) last[1] = row;
    else ranges.push([row, row]);
  }
  const texts = ranges.map(([from, to]) =>
    from === to ? `${from}` : `${from}${to === from + 1 ? ', ' : ' to '}${to}`,
  );
  const more = texts.length - MOST_ROWS;
  const shown = texts.slice(0, MOST_ROWS).join(', ') + (more > 0 ? ` and ${more} more` : '');
  return `${rows.length === 1 ? 'Row' : 'Rows'} ${shown}`;
}

/** The same thing in many rows is one line. A list without a column would else have 200 of them. */
function toLines(
  found: readonly { row: number; column: string | undefined; text: string }[],
): string[] {
  const lines = new Map<string, Set<number>>();
  for (const { row, column, text } of found) {
    const line = `${column === undefined ? '' : `, ${column}`}: ${text}`;
    lines.set(line, (lines.get(line) ?? new Set()).add(row));
  }
  return [...lines].map(([line, rows]) => rowsText([...rows]) + line);
}

/** When the catalog has another card under a number, the API also gives the id of that card, as a mistake of its own. */
export const mistakesOf = (details: readonly Mistake[]): Mistake[] =>
  details.filter(({ issue }) => !/^[\da-f]{8}-/.test(issue));

/** Row 14, Price: This is not a price. Write 45 or 45.50. */
export const mistakeLines = (mistakes: readonly Mistake[]): string[] =>
  toLines(
    mistakes.map(({ path, issue, known }) => {
      const [, , row = '', ...names] = path.split('/'); // /rows/14/card/year
      const name = names.at(-1) ?? '';
      return { row: Number(row), column: COLUMNS[name], text: mistakeText(name, issue, known) };
    }),
  );

export const warningLines = (warnings: readonly Warning[]): string[] =>
  toLines(
    warnings.map(({ row, column, issue, known }) => ({
      row,
      column: COLUMNS[column],
      text: otherText('warnings', issue, { known: plainName(known) }),
    })),
  );

/** Why the file as a whole cannot be read. */
export function fileText({ path, issue }: Mistake): string {
  const [, , row, column = ''] = path.split('/'); // /file or /rows/3/price
  return otherText('file', issue, { row, column: COLUMNS[column] });
}

/** Many lists do not name the sport, and for all of their rows it is the same one. */
export const lacksSport = (mistakes: readonly Mistake[]): boolean =>
  mistakes.some(({ path, issue }) => path.endsWith('/sport') && issue === 'required');
