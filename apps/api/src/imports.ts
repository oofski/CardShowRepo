import { createHash } from 'node:crypto';

import { businessConfig } from '@app/config';
import { cards, itemImports, type Transaction } from '@app/db';
import { cleanUpc, GRADERS, isSamePlayer, type Sport } from '@app/domain';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

import { writeAudit } from './audit.ts';
import {
  boxProblems,
  type CleanCard,
  findOrCreateCards,
  findOrCreateSealedProducts,
  fromSeller,
  inChunks,
  playerProblems,
} from './catalog.ts';
import { HttpError, type Problem } from './errors.ts';
import {
  cardInputSchema,
  centsSchema,
  sealedProductInputSchema,
  slabInputSchema,
} from './fields.ts';
import { type Author, type CleanProduct, cleanProduct, insertItems, lockSeller } from './items.ts';
import {
  headerKey,
  looksLikeDate,
  readCents,
  readSpreadsheet,
  type Spreadsheet,
  type SpreadsheetRow,
} from './spreadsheet.ts';

/** The headers that we read, first our own and then those of other programs. Capitals do not matter. */
export const COLUMNS = {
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
  ships: ['Ships', 'Shipping'],
} as const satisfies Record<string, readonly string[]>;
type Column = keyof typeof COLUMNS;

const NAMES: ReadonlyMap<string, Column> = new Map(
  (Object.entries(COLUMNS) as [Column, readonly string[]][]).flatMap(([column, headers]) =>
    headers.map((header) => [headerKey(header), column] as const),
  ),
);

/** Something that is probably wrong in a cell. The row is imported all the same. */
export interface Warning {
  row: number;
  column: Column;
  issue: 'looks_like_a_date' | 'zero_restored';
}

export interface ImportResult {
  imported: number;
  encoding: string;
  ignoredColumns: string[];
  skippedRows: number;
  warnings: Warning[];
}

const SHOWN_PROBLEMS = 200;
function refuseRows(problems: Problem[]): void {
  if (problems.length === 0) return;
  throw new HttpError(
    400,
    'invalid_rows',
    `${problems.length} problems. Nothing was imported. Correct the file and send it again`,
    problems.slice(0, SHOWN_PROBLEMS),
  );
}

/** The same limits as in a form. */
const rowSchema = z.strictObject({
  card: cardInputSchema.optional(),
  sealedProduct: sealedProductInputSchema.optional(),
  slab: slabInputSchema.nullable(),
  serial: z.string().max(20).optional(),
  priceCents: centsSchema.nullable(),
  costCents: centsSchema.nullable(),
  ships: z.boolean(),
  quantity: z.int().min(0),
});

interface Reading {
  row: number;
  product: CleanProduct;
  priceCents: number | null;
  costCents: number | null;
  ships: boolean;
  quantity: number;
}

/** Reads one row the way a person would type it into the form. Adds what is wrong to problems. */
function readRow(
  { row, cells }: SpreadsheetRow<Column>,
  defaultSport: string | undefined,
  problems: Problem[],
  warnings: Warning[],
): Reading | undefined {
  const found: Problem[] = [];
  const amount = (column: 'price' | 'cost') => {
    const text = cells[column];
    const cents = text === undefined ? null : readCents(text);
    if (cents === undefined) found.push({ path: `/${column}Cents`, issue: 'not_an_amount' });
    return cents ?? null;
  };
  if (cells.cardNumber !== undefined && looksLikeDate(cells.cardNumber)) {
    warnings.push({ row, column: 'cardNumber', issue: 'looks_like_a_date' });
  }
  const upc = restoreZero(cells.upc);
  if (upc !== cells.upc) warnings.push({ row, column: 'upc', issue: 'zero_restored' });

  const isSealed = [cells.upc, cells.product, cells.boxType].some((cell) => cell !== undefined);
  const common = {
    sport: readSport(cells.sport) ?? defaultSport,
    brand: cells.brand,
    year: cells.year,
  };
  const card = {
    ...common,
    setName: cells.set,
    insertName: cells.insert,
    cardNumber: cells.cardNumber,
    variation: cells.variation,
    parallel: cells.parallel,
    player: cells.player,
    makerCode: cells.makerCode,
  };
  const { sport: _sport, ...typedCard } = card;
  const isCard = isSealed
    ? [cells.player, cells.cardNumber].some((cell) => cell !== undefined)
    : Object.values(typedCard).some((cell) => cell !== undefined);
  const input = {
    card: isCard ? card : undefined,
    sealedProduct: isSealed
      ? { ...common, upc, name: cells.product ?? cells.set, boxType: readChoice(cells.boxType) }
      : undefined,
    slab: readSlab(cells),
    serial:
      cells.serial ??
      (cells.printRun === undefined ? undefined : `/${cells.printRun.replace(/^(?:\/|SN)/i, '')}`),
    priceCents: amount('price'),
    costCents: amount('cost'),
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
      found.push({
        path: `/${issue.path.join('/')}`,
        issue: value === undefined ? 'required' : issue.code,
      });
    }
  }
  const {
    quantity = 0,
    ships = true,
    priceCents = null,
    costCents = null,
    ...rest
  } = parsed.data ?? {};
  // Without a readable row there is nothing more to check.
  const product = parsed.success ? cleanProduct(rest, found) : undefined;
  if (quantity > 1 && product?.copy.certNumber) {
    found.push({ path: '/quantity', issue: 'one_copy_only' });
  }
  problems.push(...found.map(({ path, issue }) => ({ path: `/rows/${row}${path}`, issue })));
  return product === undefined
    ? undefined
    : { row, product, quantity, ships, priceCents, costCents };
}

const readChoice = (text: string | undefined) => text?.toLowerCase().replaceAll(/[\s/-]+/g, '_');

/** "Baseball Cards" is a category at PSA and others. */
function readSport(text: string | undefined): string | undefined {
  return readChoice(text)?.replace(/_cards$/, '');
}

function readYesOrNo(text: string | undefined): unknown {
  if (text === undefined || /^(?:yes|y|true|1)$/i.test(text)) return true;
  return /^(?:no|n|false|0)$/i.test(text) ? false : text;
}

/** Some programs put both in one column: "PSA 10", or "RAW". eBay writes the short name in brackets. */
function readSlab(cells: SpreadsheetRow<Column>['cells']) {
  const graderOf = (text: string | undefined) => {
    const name = (/\(([A-Z]+)\)\s*$/.exec(text ?? '')?.[1] ?? text)?.toUpperCase();
    return GRADERS.find((grader) => grader === name);
  };
  if (cells.grader !== undefined || cells.certNumber !== undefined || cells.grade !== undefined) {
    return {
      // An unknown name must give a problem, so it is passed on as it is.
      grader: graderOf(cells.grader) ?? cells.grader?.slice(0, 100),
      certNumber: cells.certNumber,
      grade: cells.grade,
    };
  }
  const grader = GRADERS.find((name) => cells.condition?.toUpperCase().startsWith(`${name} `));
  if (grader === undefined) return null; // a raw card, whatever its condition
  return { grader, grade: cells.condition };
}

/** A spreadsheet drops the zero in front of a UPC. The check digit makes it likely, not certain. */
function restoreZero(text: string | undefined): string | undefined {
  if (text === undefined || !/^\d{11}$/.test(text)) return text;
  return cleanUpc(`0${text}`) === undefined ? text : `0${text}`;
}

export interface ItemImport {
  file: Buffer;
  /** For a list without a column for it. */
  sport?: Sport | undefined;
  /** Import a file that was imported before. */
  repeat: boolean;
  /** Costs are for the owner only. */
  isOwner: boolean;
}

/** Adds the items in a spreadsheet, all private (LIST-2). All rows or none, so a correction is easy. */
export async function importItems(
  tx: Transaction,
  { sellerId, userId }: Author,
  { file, sport, repeat, isOwner }: ItemImport,
): Promise<ImportResult> {
  const { importRows } = businessConfig.inventory;
  const table = readSpreadsheet(file, NAMES, importRows);
  if (!isOwner && table.rows.some(({ cells }) => cells.cost !== undefined)) {
    throw new HttpError(403, 'owner_only', 'Only the owner of the seller account can set the cost');
  }
  const problems: Problem[] = [];
  const warnings: Warning[] = [];
  const readings = table.rows.flatMap((row) => readRow(row, sport, problems, warnings) ?? []);
  refuseRows(problems);
  const total = readings.reduce((sum, { quantity }) => sum + quantity, 0);
  if (total > importRows) {
    refuseRows([{ path: '/file', issue: 'too_many_items' }]);
  }

  // Two clicks on the button must not double the inventory.
  await lockSeller(tx, sellerId);
  const fileHash = createHash('sha256').update(file).digest('hex');
  const [earlier] = await tx
    .select({ id: itemImports.id })
    .from(itemImports)
    .where(and(eq(itemImports.sellerId, sellerId), eq(itemImports.fileHash, fileHash)))
    .limit(1);
  if (earlier !== undefined && !repeat) {
    throw new HttpError(409, 'already_imported', 'This file was imported before. Send repeat=true');
  }

  const rows = await resolveRows(tx, readings, userId);
  await insertItems(
    tx,
    rows.flatMap(({ quantity, ...row }) =>
      Array.from({ length: quantity }, () => ({ sellerId, ...row })),
    ),
  );
  const [record] = await tx
    .insert(itemImports)
    .values({ sellerId, userId, fileHash, itemCount: total })
    .returning({ id: itemImports.id });
  await writeAudit(tx, {
    actorId: userId,
    action: 'seller.items_imported',
    entity: 'seller_account',
    entityId: sellerId,
    after: { importId: record?.id, itemCount: total },
  });
  return { imported: total, ...describe(table), warnings };
}

function describe({ encoding, ignoredColumns, skippedRows }: Spreadsheet<Column>) {
  return { encoding, ignoredColumns, skippedRows };
}

/** Finds or adds all cards and boxes with a few statements, and gives every row its columns. */
async function resolveRows(tx: Transaction, readings: Reading[], userId: string) {
  const origin = fromSeller(userId);
  const problems: Problem[] = [];
  const report = (row: number, found: Problem[]) =>
    problems.push(...found.map(({ path, issue }) => ({ path: `/rows/${row}${path}`, issue })));

  const wantedCards = readings.flatMap(({ product }) => product.card ?? []);
  const foundCards = await findOrCreateCards(tx, wantedCards, origin);
  const boxes = readings.filter(({ product }) => product.sealedProduct !== undefined);
  const foundBoxes = await findOrCreateSealedProducts(
    tx,
    boxes.flatMap(({ product }) => product.sealedProduct ?? []),
    origin,
  );
  const boxOf = new Map(boxes.map((reading, index) => [reading.row, foundBoxes[index]]));

  const rows = readings.map(({ row, product, ...terms }) => {
    const card = product.card === undefined ? undefined : foundCards.get(product.card.identityKey);
    if (product.card !== undefined && card !== undefined) {
      report(row, playerProblems(product.card, card));
    }
    const box = boxOf.get(row);
    if (box !== undefined) report(row, boxProblems(box));
    return {
      ...terms,
      ...product.copy,
      cardId: card?.id ?? null,
      sealedProductId: box?.id ?? null,
    };
  });
  refuseRows(problems);
  return rows;
}

export interface CatalogImportResult extends Omit<ImportResult, 'imported'> {
  added: number;
  /** Cards that a seller had typed in, and that now come from this list. */
  confirmed: number;
  /** Cards that the catalog knows with another player. They are left as they are. */
  conflicts: { row: number; cardId: string }[];
}

/**
 * Adds the cards of a checklist to the catalog. The admin says where the list comes from, and needs the
 * right to use it (ground rule 9, Q6).
 */
export async function importCards(
  tx: Transaction,
  {
    file,
    sport,
    source,
    userId,
  }: Pick<ItemImport, 'file' | 'sport'> & { source: string; userId: string },
): Promise<CatalogImportResult> {
  const table = readSpreadsheet(file, NAMES, businessConfig.inventory.importRows);
  const problems: Problem[] = [];
  const warnings: Warning[] = [];
  const listed = new Map<string, { row: number; card: CleanCard }>();
  for (const { row, cells } of table.rows) {
    const { product } = readRow({ row, cells: onlyCard(cells) }, sport, problems, warnings) ?? {};
    const card = product?.card;
    if (card === undefined) continue;
    const same = listed.get(card.identityKey);
    // Checklists give each player of a card with several players a line of their own.
    if (same === undefined) listed.set(card.identityKey, { row, card });
    else if (!same.card.player.split(' / ').some((player) => isSamePlayer({ player }, card))) {
      same.card.player += ` / ${card.player}`;
    }
  }
  refuseRows(problems);

  const known = new Map<string, { id: string; player: string; source: string }>();
  for (const chunk of inChunks([...listed.keys()].toSorted())) {
    const rows = await tx
      .select({ key: cards.identityKey, id: cards.id, player: cards.player, source: cards.source })
      .from(cards)
      .where(inArray(cards.identityKey, chunk));
    for (const { key, ...card } of rows) known.set(key, card);
  }
  const origin = { source, createdBy: null };
  const conflicts: CatalogImportResult['conflicts'] = [];
  const confirmed: string[] = [];
  for (const [key, { row, card }] of listed) {
    const existing = known.get(key);
    if (existing === undefined) continue;
    if (!isSamePlayer(existing, card)) conflicts.push({ row, cardId: existing.id });
    else if (existing.source === fromSeller(userId).source) {
      const { identityKey: _key, ...spelling } = card;
      await tx
        .update(cards)
        .set({ ...spelling, ...origin })
        .where(eq(cards.id, existing.id));
      confirmed.push(existing.id);
    }
  }
  const fresh = [...listed].filter(([key]) => !known.has(key)).map(([, { card }]) => card);
  await findOrCreateCards(tx, fresh, origin);
  await writeAudit(tx, {
    actorId: userId,
    action: 'catalog.cards_imported',
    entity: 'user',
    entityId: userId,
    after: { source, added: fresh.length, confirmed: confirmed.length },
  });
  return {
    added: fresh.length,
    confirmed: confirmed.length,
    conflicts,
    ...describe(table),
    warnings,
  };
}

const CARD_COLUMNS: Column[] = [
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
];
const onlyCard = (cells: SpreadsheetRow<Column>['cells']) =>
  Object.fromEntries(
    CARD_COLUMNS.flatMap((column) => (cells[column] ? [[column, cells[column]]] : [])),
  );
