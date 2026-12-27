import { cleanGrade, cleanUpc, GRADERS, type Sport } from '@app/domain';
import { z } from 'zod';

import { type CleanCard, cleanCard } from './catalog.ts';
import type { Problem } from './errors.ts';
import {
  cardInputSchema,
  centsSchema,
  idSchema,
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
  autograph: ['Autograph', 'Auto', 'Autographed'],
  rookie: ['Rookie', 'RC', 'Rookie Card'],
  flags: ['Flags'], // of CollX, such as "RC, SN999"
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
  'maybe_autograph',
  'maybe_rookie',
  'known_by_another_name',
  'id_of_another_card',
  'id_of_another_box',
] as const;
export interface Warning {
  row: number;
  column: Column;
  issue: (typeof WARNINGS)[number];
  /** What the row becomes, where that is not what is written in it. */
  known?: string;
}
type Warn = (column: Column, issue: Warning['issue']) => void;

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

const LONGEST_CELL = 200;

/** The same limits as in a form. */
const rowSchema = z.strictObject({
  cardId: idSchema.optional(),
  card: cardInputSchema.optional(),
  sealedProductId: idSchema.optional(),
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
  /** What else a row says that has an id. Only for a warning. */
  typed: { card?: CleanCard | undefined; upc?: string | undefined };
  product: CleanProduct;
  priceCents: number | null;
  costCents: number | null;
  ships: boolean;
  quantity: number;
}

/** What counts where a row says nothing. */
export interface Defaults {
  sport: Sport | undefined;
  ships: boolean;
}

/**
 * Reads one row the way a person would type it into the form. Adds what is wrong to the report, and then
 * returns nothing. A cell that could mean two things is a problem: a wrong price is worse than no import.
 */
export function readRow(
  { row, cells }: SpreadsheetRow<Column>,
  { sport: defaultSport, ships: shipsAtFirst }: Defaults,
  report: Report,
): Reading | undefined {
  const found: Problem[] = [];
  const warn: Warn = (column, issue) => report.warnings.push({ row, column, issue });
  for (const [column, text] of Object.entries(cells)) {
    // The first check, because the patterns after it take very long on a long run of spaces.
    if (text.length > LONGEST_CELL) found.push({ path: `/${column}`, issue: 'too_big' });
    else if (isFormulaError(text)) found.push({ path: `/${column}`, issue: 'formula_error' });
  }
  if (cells.cardNumber !== undefined && /^#?\d+\s*\/\s*\d+$/.test(cells.cardNumber)) {
    found.push({ path: '/cardNumber', issue: 'looks_like_a_serial' });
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
    ...readProduct({ ...cells, ...(upc && { upc }) }, defaultSport, found, warn),
    slab: readSlab(cells, found, () => warn('condition', 'maybe_graded')),
    serial: cells.serial ?? readPrintRun(cells.printRun),
    priceCents: readAmount('price'),
    costCents: readAmount('cost'),
    ships: cells.ships === undefined ? shipsAtFirst : readYesOrNo(cells.ships),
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
  const { quantity, ships, priceCents, costCents, ...rest } = parsed.data;
  const product = cleanProduct(rest, found);
  const { certNumber, serial } = product.copy;
  // Both belong to one copy, except for a serial that only says how many there are.
  const isOneCopy = certNumber !== null || (serial !== null && !serial.startsWith('/'));
  if (quantity > 1 && isOneCopy) found.push({ path: '/quantity', issue: 'one_copy_only' });
  else if (serial?.startsWith('/') && quantity > Number(serial.slice(1))) {
    found.push({ path: '/quantity', issue: 'more_than_print_run' });
  }
  report.addProblems(row, found);
  if (found.length > 0) return undefined;
  const typed = {
    card: product.cardId === undefined ? undefined : readTypedCard(cells, defaultSport),
    upc: upc === undefined ? undefined : cleanUpc(upc),
  };
  return { row, product, typed, quantity, ships, priceCents, costCents };
}

/** The card that a row describes next to an id, if it describes one. */
function readTypedCard(cells: Cells, defaultSport: Sport | undefined): CleanCard | undefined {
  const { cardId: _cardId, ...others } = cells;
  const product = readProduct(others, defaultSport, [], () => {});
  const parsed = cardInputSchema.safeParse('card' in product ? product.card : undefined);
  return parsed.success ? cleanCard(parsed.data, '', []) : undefined;
}

/** The columns that say which card it is. */
const CARD_COLUMNS = [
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
const CHECKLIST_COLUMNS = ['sport', ...CARD_COLUMNS, 'autograph', 'rookie', 'flags'] as const;
export const onlyCard = (cells: Cells): Cells =>
  Object.fromEntries(
    CHECKLIST_COLUMNS.flatMap((column) => (cells[column] ? [[column, cells[column]]] : [])),
  );

/** Columns that hold the name of something. In some lists they only say whether there is one. */
const NAMING_COLUMNS = ['insert', 'variation', 'parallel'] as const satisfies Column[];

function readProduct(cells: Cells, defaultSport: Sport | undefined, found: Problem[], warn: Warn) {
  // The answer to a question about the catalog, so it counts instead of what is typed in the row.
  if (cells.cardId !== undefined) return { cardId: cells.cardId };
  if (cells.sealedProductId !== undefined) return { sealedProductId: cells.sealedProductId };

  const has = (columns: readonly Column[]) => columns.some((column) => cells[column] !== undefined);
  const isSealed = has(['upc', 'product', 'boxType']);
  const isCard = has(isSealed ? ['player', 'cardNumber'] : CARD_COLUMNS);
  for (const column of NAMING_COLUMNS) {
    const text = unlessNone(cells[column]);
    if (text === undefined) continue;
    if (/^(?:yes|y|true|x)$/i.test(text)) found.push({ path: `/${column}`, issue: 'needs_a_name' });
    // A box "Prizm Blaster, Pink Ice" is another product than a Prizm Blaster.
    else if (isSealed && !isCard) found.push({ path: `/${column}`, issue: 'only_for_cards' });
  }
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
        isAutograph: readFlag(cells, 'autograph', found, warn),
        isRookie: readFlag(cells, 'rookie', found, warn),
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

const FLAG_WORDS = {
  autograph: { mark: 'AU', name: /\b(?:autos?|autograph(?:s|ed)?|signatures?|signed)\b/i },
  rookie: { mark: 'RC', name: /\b(?:rookies?|rc)\b/i },
} as const;

/**
 * Whether the row says that the card is an autograph or a rookie card. A name does not: the signature on
 * "Facsimile Autographs" is printed, and "Super Rookies" can show old players. So a name only warns.
 */
function readFlag(
  cells: Cells,
  column: keyof typeof FLAG_WORDS,
  found: Problem[],
  warn: Warn,
): unknown {
  const { mark, name } = FLAG_WORDS[column];
  const isMark = (text: string) => text.toUpperCase() === mark;
  const text = cells[column];
  // Without the mark the card can still be one: Flags only lists what the program knows.
  const isFlagged = cells.flags?.split(/[\s,;]+/).some(isMark) ?? false;
  if (text === undefined) {
    if (isFlagged) return true;
    const named = NAMING_COLUMNS.find((one) => name.test(cells[one] ?? ''));
    if (named !== undefined) warn(named, `maybe_${column}`);
    return undefined;
  }
  const said = isMark(text) ? true : readYesOrNo(text);
  if (said === false && isFlagged) found.push({ path: `/${column}`, issue: 'contradicts_flags' });
  return said;
}

const unlessNone = (text: string | undefined) =>
  text !== undefined && /^(?:n\/?a|none|no|n|false|-|\?)$/i.test(text) ? undefined : text;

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

function readYesOrNo(text: string): unknown {
  if (/^(?:yes|y|true|1)$/i.test(text)) return true;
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

const NOTHING = /^(?:raw|ungraded|not graded|none|n\/?a|-)$/i;
const RAW_CONDITION = /^(?:raw|ungraded|(?:not|never) graded)\b/i;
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
function readSlab(cells: Cells, found: Problem[], warn: () => void) {
  const { certNumber } = cells;
  const [grader, grade] = [cells.grader, cells.grade].map((cell) =>
    cell !== undefined && NOTHING.test(cell) ? undefined : cell,
  );
  const condition =
    cells.condition !== undefined && RAW_CONDITION.test(cells.condition)
      ? undefined
      : cells.condition;
  const looksGraded = condition !== undefined && /\d/.test(condition);

  if (grader === undefined && grade === undefined) {
    if (condition !== undefined && COMPANY.test(condition)) {
      const slab = splitGrade(condition);
      if (slab !== undefined) return { ...slab, certNumber };
      found.push({ path: '/condition', issue: 'unknown_grader' });
      return null;
    }
    if (looksGraded) warn();
    // A number without a grader is a problem, unless the row says that the card is raw.
    return certNumber === undefined ? null : { grader, certNumber, grade };
  }
  const inGrade = grader === undefined ? splitGrade(grade) : undefined;
  if (inGrade !== undefined) return { ...inGrade, certNumber };
  // eBay writes the short name in brackets. An unknown name is passed on, and becomes a problem.
  const name = (/\(([A-Z]+)\)$/.exec(grader ?? '')?.[1] ?? grader)?.toUpperCase();
  const known = GRADERS.find((one) => one === name);
  if (known === undefined || grade !== undefined)
    return { grader: known ?? grader, certNumber, grade };
  const isGrade = condition !== undefined && cleanGrade(known, condition) !== undefined;
  if (looksGraded && !isGrade) warn();
  return { grader: known, certNumber, grade: isGrade ? condition : undefined };
}
