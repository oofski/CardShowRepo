import { cleanUpc, GRADERS, type Sport } from '@app/domain';
import { z } from 'zod';

import type { Problem } from './errors.ts';
import {
  cardInputSchema,
  centsSchema,
  sealedProductInputSchema,
  slabInputSchema,
} from './fields.ts';
import { type CleanProduct, cleanProduct } from './products.ts';
import {
  headerKey,
  isFormulaError,
  looksLikeDate,
  readCents,
  type SpreadsheetRow,
} from './spreadsheet.ts';

/** The headers that we read, first our own and then those of other programs. Capitals do not matter. */
export const COLUMNS = {
  cardId: ['Card ID'],
  sealedProductId: ['Sealed Product ID'],
  sport: ['Sport', 'Category'],
  brand: ['Brand', 'Manufacturer', 'Card Company', 'Maker'],
  year: ['Year', 'Card Year', 'Season', 'Year Manufactured'],
  set: ['Set', 'Set Name', 'Card Set', 'Product Set'],
  insert: ['Insert', 'Insert Name', 'Insert Set', 'Subset'],
  cardNumber: ['Card Number', 'Card #', 'Card No', 'Card Num', 'Number', 'No.', '#'],
  player: ['Player', 'Player Name', 'Subject', 'Player/Athlete', 'Athlete', 'Name'],
  variation: ['Variation', 'Variant'],
  parallel: ['Parallel', 'Parallel/Variety', 'Color', 'Refractor'],
  makerCode: ['Maker Code', 'CMP Code', 'CMP'],
  serial: ['Serial', 'Serial Number', 'Serial No', 'Numbered'],
  printRun: ['Print Run', 'Numbered To'],
  grader: ['Grader', 'Grading Company', 'Grading Co', 'Professional Grader', 'Graded By'],
  grade: ['Grade', 'Card Grade'],
  certNumber: [
    'Cert Number',
    'Cert',
    'Cert #',
    'Cert No',
    'PSA Cert',
    'Certification Number',
    'Certificate Number',
    'Graded Cert #',
    'Slab Number',
  ],
  condition: ['Condition', 'Card Condition'],
  upc: ['UPC', 'UPC Code', 'Barcode'],
  product: ['Product', 'Product Name'],
  boxType: ['Box Type', 'Product Type'],
  price: ['Price', 'Asking Price', 'List Price', 'Current Price', 'Sticker Price'],
  cost: [
    'Cost',
    'Purchase Price',
    'Price Paid',
    'Paid',
    'Investment',
    'Cost Per Item',
    'My Cost',
    'Cost Basis',
  ],
  quantity: ['Quantity', 'Qty', 'Count', 'Available Quantity'],
  ships: ['Ships'], // "Shipping" is usually what it costs
} as const satisfies Record<string, readonly string[]>;
export type Column = keyof typeof COLUMNS;
type Cells = SpreadsheetRow<Column>['cells'];

export const HEADER_NAMES: ReadonlyMap<string, Column> = new Map(
  (Object.entries(COLUMNS) as [Column, readonly string[]][]).flatMap(([column, headers]) =>
    headers.map((header) => [headerKey(header), column] as const),
  ),
);

/** Something that may be wrong in a cell. The row is imported all the same. */
export const WARNINGS = [
  'looks_like_a_date',
  'zero_restored',
  'maybe_graded',
  'known_by_another_name',
] as const;
export interface Warning {
  row: number;
  column: Column;
  issue: (typeof WARNINGS)[number];
}

/** What is wrong with the rows of a file, and what may be. */
export class Report {
  readonly problems: Problem[] = [];
  readonly warnings: Warning[] = [];

  /** The path of each problem starts at the row. */
  addProblems(row: number, found: readonly Problem[]): void {
    for (const problem of found) {
      this.problems.push({ ...problem, path: `/rows/${row}${problem.path}` });
    }
  }
}

/** The same limits as in a form. */
const rowSchema = z.strictObject({
  cardId: z.uuid().optional(),
  card: cardInputSchema.optional(),
  sealedProductId: z.uuid().optional(),
  sealedProduct: sealedProductInputSchema.optional(),
  slab: slabInputSchema.nullable(),
  serial: z.string().max(20).optional(),
  priceCents: centsSchema.nullable(),
  costCents: centsSchema.nullable(),
  ships: z.boolean(),
  quantity: z.int().min(0),
});

export interface Reading {
  row: number;
  product: CleanProduct;
  priceCents: number | null;
  costCents: number | null;
  ships: boolean;
  quantity: number;
}

/**
 * Reads one row the way a person would type it into the form. Adds what is wrong to the report, and then
 * returns nothing. A cell that could mean two things is a problem: a wrong price is worse than no import.
 */
export function readRow(
  { row, cells }: SpreadsheetRow<Column>,
  defaultSport: Sport | undefined,
  report: Report,
): Reading | undefined {
  const found: Problem[] = [];
  const warn = (column: Column, issue: Warning['issue']) =>
    report.warnings.push({ row, column, issue });
  for (const [column, text] of Object.entries(cells)) {
    if (isFormulaError(text)) found.push({ path: `/${column}`, issue: 'formula_error' });
  }
  if (found.length > 0) {
    report.addProblems(row, found);
    return undefined;
  }

  const readAmount = (column: 'price' | 'cost') => {
    const text = cells[column];
    if (text === undefined || (column === 'price' && /^ask(?: me)?$/i.test(text))) return null;
    const cents = readCents(text);
    if (cents === undefined) found.push({ path: `/${column}Cents`, issue: 'not_an_amount' });
    return cents ?? null;
  };
  const upc = restoreZero(cells.upc);
  if (upc !== cells.upc) warn('upc', 'zero_restored');
  if (cells.cardNumber !== undefined && looksLikeDate(cells.cardNumber)) {
    warn('cardNumber', 'looks_like_a_date');
  }
  const input = {
    ...readProduct({ ...cells, ...(upc && { upc }) }, defaultSport),
    slab: readSlab(cells, found, () => warn('condition', 'maybe_graded')),
    serial: cells.serial ?? readPrintRun(cells.printRun),
    priceCents: readAmount('price'),
    costCents: readAmount('cost'),
    ships: readYesOrNo(cells.ships),
    quantity: cells.quantity === undefined ? 1 : Number(cells.quantity),
  };
  const parsed = rowSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const value = issue.path.reduce<unknown>(
        (part, key) =>
          typeof part === 'object' && part !== null ? Reflect.get(part, key) : undefined,
        input,
      );
      const path = `/${issue.path.join('/')}`;
      found.push({ path, issue: value === undefined ? 'required' : issue.code });
    }
    report.addProblems(row, found);
    return undefined;
  }
  const { quantity, ships, priceCents, costCents, ...typed } = parsed.data;
  const product = cleanProduct(typed, found);
  const { certNumber, serial } = product.copy;
  // Both belong to one copy, except for a serial that only says how many there are.
  const isOneCopy = certNumber !== null || (serial !== null && !serial.startsWith('/'));
  if (quantity > 1 && isOneCopy) found.push({ path: '/quantity', issue: 'one_copy_only' });
  report.addProblems(row, found);
  return found.length > 0 ? undefined : { row, product, quantity, ships, priceCents, costCents };
}

/** The columns that describe a card. A checklist has no others. */
const CARD_COLUMNS = [
  'sport',
  'brand',
  'year',
  'set',
  'insert',
  'cardNumber',
  'player',
  'variation',
  'parallel',
  'makerCode',
] as const satisfies Column[];
export const onlyCard = (cells: Cells): Cells =>
  Object.fromEntries(
    CARD_COLUMNS.flatMap((column) => (cells[column] ? [[column, cells[column]]] : [])),
  );

function readProduct(cells: Cells, defaultSport: Sport | undefined) {
  // The answer to a question about the catalog, so it counts instead of what is typed in the row.
  if (cells.cardId !== undefined) return { cardId: cells.cardId };
  if (cells.sealedProductId !== undefined) return { sealedProductId: cells.sealedProductId };

  const has = (columns: readonly Column[]) => columns.some((column) => cells[column] !== undefined);
  const isSealed = has(['upc', 'product', 'boxType']);
  const isCard = has(isSealed ? ['player', 'cardNumber'] : CARD_COLUMNS.slice(1));
  const common = {
    sport: readSport(cells.sport) ?? defaultSport,
    brand: cells.brand,
    year: cells.year,
  };
  return {
    ...(isCard && {
      card: {
        ...common,
        setName: cells.set,
        insertName: unlessNone(cells.insert),
        cardNumber: cells.cardNumber?.replace(/^(\d+)\.0$/, '$1'), // from a program that converts files
        variation: unlessNone(cells.variation),
        parallel: unlessNone(cells.parallel),
        player: cells.player,
        makerCode: cells.makerCode,
      },
    }),
    ...(isSealed && {
      sealedProduct: {
        ...common,
        upc: cells.upc,
        name: readBoxName(cells),
        boxType: readBoxType(cells.boxType),
      },
    }),
  };
}

const unlessNone = (text: string | undefined) =>
  text !== undefined && /^(?:n\/?a|none|-|\?)$/i.test(text) ? undefined : text;

const readChoice = (text: string | undefined) => text?.toLowerCase().replaceAll(/[\s/-]+/g, '_');

/** "Baseball Cards" is a category at PSA and others. */
const readSport = (text: string | undefined) => readChoice(text)?.replace(/_cards$/, '');

const BOX_WORDS: Record<string, string> = {
  hobby: 'hobby_box',
  jumbo: 'jumbo_box',
  mega: 'mega_box',
  retail: 'retail_box',
  blaster_box: 'blaster',
  value_box: 'blaster',
  hanger_box: 'hanger',
  cello: 'cello_pack',
};
function readBoxType(text: string | undefined): string | undefined {
  const choice = readChoice(text);
  return choice === undefined ? undefined : (BOX_WORDS[choice] ?? choice);
}

/** "Series 1" in one column and "Hobby Box" in the other are one name. */
function readBoxName({ set, product }: Cells): string | undefined {
  if (set === undefined || product === undefined) return product ?? set;
  return product.toLowerCase().includes(set.toLowerCase()) ? product : `${set} ${product}`;
}

function readYesOrNo(text: string | undefined): unknown {
  if (text === undefined || /^(?:yes|y|true|1)$/i.test(text)) return true;
  return /^(?:no|n|false|0)$/i.test(text) ? false : text;
}

/** 99, /99 and SN99 all say how many copies there are. */
const readPrintRun = (text: string | undefined) =>
  text === undefined ? undefined : `/${text.replace(/^(?:\/|SN)/i, '')}`;

/** A spreadsheet drops the zero in front of a UPC. The check digit makes it likely, not certain. */
function restoreZero(text: string | undefined): string | undefined {
  if (text === undefined || !/^\d{11}$/.test(text)) return text;
  return cleanUpc(`0${text}`) === undefined ? text : `0${text}`;
}

const RAW = /^(?:raw|ungraded|not graded|none|n\/?a|-)$/i;
/** Grading companies, also those that we do not take. Some short names are normal words too. */
const COMPANY =
  /\b(?:PSA|BGS|SGC|CGC|BVG|BCCG|BECKETT|CSG|HGA|GMA)(?![A-Z])|\b(?:TAG|ISA|AGS|ACE)[\s:-]*\d|\bGRADED\b/i;

/** "PSA 10", "PSA10" or "Graded PSA: 10" */
function splitGrade(text: string | undefined) {
  const [, name, grade] =
    /^(?:graded\s+)?(PSA|BGS|SGC|CGC|TAG)(?![A-Z])[\s:-]*(.+)$/i.exec(text ?? '') ?? [];
  const grader = GRADERS.find((one) => one === name?.toUpperCase());
  return grader === undefined ? undefined : { grader, grade };
}

/**
 * The slab of a row. Many programs put grader and grade in the column for the condition. When that names
 * a grading company and we cannot read it, it is a problem: a PSA 10 must not become a raw card.
 */
function readSlab(
  { grader, grade, certNumber, condition }: Cells,
  found: Problem[],
  warn: () => void,
) {
  const isRaw = [grader, grade].every((cell) => cell === undefined || RAW.test(cell));
  if (isRaw && (grader ?? grade) !== undefined && certNumber === undefined) return null;
  if (grader === undefined && grade === undefined) {
    if (condition !== undefined && COMPANY.test(condition)) {
      const slab = splitGrade(condition);
      if (slab === undefined) found.push({ path: '/condition', issue: 'unknown_grader' });
      return slab === undefined ? null : { ...slab, certNumber };
    }
    if (condition !== undefined && /\b(?:gem|mint|pristine)\b.*\d/i.test(condition)) warn();
    if (certNumber === undefined) return null;
  }
  const inGrade = grader === undefined ? splitGrade(grade) : undefined;
  if (inGrade !== undefined) return { ...inGrade, certNumber };
  // eBay writes the short name in brackets. An unknown name is passed on, and becomes a problem.
  const name = (/\(([A-Z]+)\)$/.exec(grader ?? '')?.[1] ?? grader)?.toUpperCase();
  return { grader: GRADERS.find((one) => one === name) ?? grader, certNumber, grade };
}
