import { createHash } from 'node:crypto';

import { businessConfig } from '@app/config';
import { cardJoins, cards, itemImports, type Transaction, writeAudit } from '@app/db';
import { cardIdentityKey, isSamePlayer, type Sport } from '@app/domain';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import {
  type Author,
  boxProblems,
  CARD_FLAGS,
  type CleanCard,
  type CleanSealedProduct,
  compareBoxes,
  describeBox,
  describeCard,
  findBox,
  findCard,
  findOrCreateCards,
  findOrCreateSealedProducts,
  FROM_SELLER,
  inChunks,
  lockCatalog,
  playerProblems,
} from './catalog.ts';
import { HttpError } from './errors.ts';
import {
  type Column,
  HEADER_NAMES,
  onlyCard,
  type Reading,
  readRow,
  Report,
  type Warning,
} from './import-rows.ts';
import { insertItems, lockSeller } from './items.ts';
import { lockWants, moveWants } from './moving-wants.ts';
import { readSpreadsheet, type Spreadsheet } from './spreadsheet.ts';

export interface ImportResult {
  imported: number;
  encoding: string;
  ignoredColumns: string[];
  skippedRows: number;
  warnings: Warning[];
}

const LARGEST_FILE = {
  maxRows: businessConfig.inventory.importRows,
  maxColumns: businessConfig.inventory.importColumns,
};
const SHOWN_PROBLEMS = 200;
function refuseProblems({ problems }: Report): void {
  if (problems.length === 0) return;
  throw new HttpError(
    400,
    'invalid_rows',
    `${problems.length} problems. Nothing was imported. Correct the file and send it again`,
    problems.slice(0, SHOWN_PROBLEMS),
  );
}

export interface ItemImport {
  file: Buffer;
  /** For a list without a column for it. */
  sport?: Sport | undefined;
  /** The same. */
  ships: boolean;
  /** Import a file that was imported before. */
  repeat: boolean;
  /** Costs are for the owner only. */
  isOwner: boolean;
}

/** Adds the items in a spreadsheet, all private (LIST-2). All rows or none, so a correction is easy. */
export async function importItems(
  tx: Transaction,
  author: Author,
  { file, sport, ships, repeat, isOwner }: ItemImport,
): Promise<ImportResult> {
  const { sellerId, userId } = author;
  const { importRows } = businessConfig.inventory;
  const table = readSpreadsheet(file, HEADER_NAMES, LARGEST_FILE);
  if (!isOwner && table.rows.some(({ cells }) => cells.cost !== undefined)) {
    throw new HttpError(403, 'owner_only', 'Only the owner of the seller account can set the cost');
  }
  const report = new Report();
  const readings = table.rows.flatMap((row) => readRow(row, { sport, ships }, report) ?? []);
  const total = readings.reduce((sum, { quantity }) => sum + quantity, 0);
  if (total > importRows) report.problems.push({ path: '/file', issue: 'too_many_items' });
  compareRows(readings, report);
  refuseProblems(report);

  // Two clicks on the button must not double the inventory.
  await lockSeller(tx, sellerId);
  // For each item Postgres checks that its card exists, and it can remember how from a moment when there were
  // hardly any cards. Then it reads the whole table for each row of a large file. This makes it look again.
  await tx.execute(sql`set local plan_cache_mode = force_custom_plan`);
  const fileHash = createHash('sha256').update(file).digest('hex');
  const isSameFile = and(eq(itemImports.sellerId, sellerId), eq(itemImports.fileHash, fileHash));
  if (!repeat && (await tx.$count(itemImports, isSameFile)) > 0) {
    throw new HttpError(409, 'already_imported', 'This file was imported before. Send repeat=true');
  }

  const rows = await resolveRows(tx, readings, author, report);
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
  return { imported: total, ...describe(table, report) };
}

function describe(
  { encoding, ignoredColumns, skippedRows }: Spreadsheet<Column>,
  { warnings }: Report,
) {
  return { encoding, ignoredColumns, skippedRows, warnings };
}

/** Finds rows of the file that contradict each other. The later row is the one that is reported. */
function compareRows(readings: readonly Reading[], report: Report): void {
  const firstCards = new Map<string, CardRow>();
  const firstBoxes = new Map<string, { row: number; box: CleanSealedProduct }>();
  for (const { row, product } of readings) {
    const { card, sealedProduct: box } = product;
    if (card !== undefined) {
      const first = firstCards.get(card.identityKey);
      if (first === undefined) firstCards.set(card.identityKey, { row, card });
      else if (!isSamePlayer(first.card, card)) {
        const known = `${first.card.player} (row ${first.row})`;
        report.addProblems(row, [{ path: '/card/player', issue: 'other_player', known }]);
      } else joinFlags(first, { row, card }, report);
    }
    if (box?.upc) {
      const first = firstBoxes.get(box.upc);
      if (first === undefined) firstBoxes.set(box.upc, { row, box });
      else if (compareBoxes(box, first.box) !== 'same') {
        const known = `${describeBox(first.box)} (row ${first.row})`;
        report.addProblems(row, [{ path: '/sealedProduct/upc', issue: 'other_product', known }]);
      }
    }
  }
}

interface CardRow {
  row: number;
  card: CleanCard;
}

/** Two rows with the same card: what only one of them says counts for both. */
function joinFlags(first: CardRow, { row, card }: CardRow, report: Report): void {
  for (const flag of CARD_FLAGS) {
    const known = first.card[flag] ?? card[flag];
    if ((card[flag] ?? known) !== known) {
      const text = `${known === true ? 'yes' : 'no'} (same card as row ${first.row})`;
      report.addProblems(row, [{ path: `/card/${flag}`, issue: 'contradicts_row', known: text }]);
    }
    first.card[flag] = known;
    card[flag] = known;
  }
}

/** Finds or adds all cards and boxes with a few statements, and gives every row its columns. */
async function resolveRows(
  tx: Transaction,
  readings: readonly Reading[],
  author: Author,
  report: Report,
) {
  const foundCards = await findOrCreateCards(
    tx,
    readings.flatMap(({ product }) => product.card ?? []),
    author,
  );
  const boxRows = readings.filter(({ product }) => product.sealedProduct !== undefined);
  const foundBoxes = await findOrCreateSealedProducts(
    tx,
    boxRows.flatMap(({ product }) => product.sealedProduct ?? []),
    author,
  );
  const boxOf = new Map(boxRows.map((reading, index) => [reading.row, foundBoxes[index]]));

  const rows = [];
  for (const { row, product, typed, ...terms } of readings) {
    let { cardId = null, sealedProductId = null } = product;
    if (cardId !== null) {
      const known = await findCard(tx, author.sellerId, cardId);
      cardId = known?.id ?? cardId; // another one, when an admin has joined the two
      if (known === undefined) report.addProblems(row, [{ path: '/cardId', issue: 'not_found' }]);
      // Computed again, because a checklist can have changed the key that is stored.
      else if (typed.card !== undefined && typed.card.identityKey !== cardIdentityKey(known)) {
        const issue = 'id_of_another_card';
        report.warnings.push({ row, column: 'cardId', issue, known: describeCard(known) });
      }
    }
    if (sealedProductId !== null) {
      const known = await findBox(tx, author.sellerId, sealedProductId);
      if (known === undefined) {
        report.addProblems(row, [{ path: '/sealedProductId', issue: 'not_found' }]);
      } else if (typed.upc !== undefined && typed.upc !== known.upc) {
        const issue = 'id_of_another_box';
        report.warnings.push({ row, column: 'sealedProductId', issue, known: describeBox(known) });
      }
    }
    const card = product.card && foundCards.get(product.card.identityKey);
    if (product.card !== undefined && card !== undefined) {
      report.addProblems(row, playerProblems(product.card, card));
      cardId = card.id;
    }
    const box = boxOf.get(row);
    if (product.sealedProduct !== undefined && box !== undefined) {
      const comparison = compareBoxes(product.sealedProduct, box);
      if (comparison === 'other_box') report.addProblems(row, boxProblems(box));
      if (comparison === 'other_name') {
        // The barcode says which box it is. Everyone words the name in another way.
        const issue = 'known_by_another_name';
        report.warnings.push({ row, column: 'product', issue, known: describeBox(box) });
      }
      sealedProductId = box.id;
    }
    rows.push({ ...terms, ...product.copy, cardId, sealedProductId });
  }
  refuseProblems(report);
  return rows;
}

export interface CatalogImportResult extends Omit<ImportResult, 'imported'> {
  added: number;
  /** Cards that a seller had typed in, and that now come from this list. */
  confirmed: number;
  /** Cards that came from a list before, for which this one changed autograph or rookie. */
  updated: number;
  /** Cards that the catalog had with another player. */
  conflicts: { row: number; cardId: string }[];
  /** Rows that became one card with several players. */
  joined: { row: number; withRow: number }[];
}

/**
 * Adds the cards of a checklist to the catalog for everyone. The admin says where the list comes from, and
 * needs the right to use it (ground rule 9, Q6).
 *
 * Where a seller has typed in another player under a number, the list gets the number. The card of the
 * seller stays as it is, next to it: maybe not the name was wrong, but the number. Whoever looks for that card
 * still does.
 *
 * What the list says about autographs and rookies counts, also for cards of an older list. An empty cell
 * changes nothing.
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
  const table = readSpreadsheet(file, HEADER_NAMES, LARGEST_FILE);
  const report = new Report();
  const { listed, joined } = joinPlayers(
    table.rows.flatMap(
      ({ row, cells }) =>
        readRow({ row, cells: onlyCard(cells) }, { sport, ships: false }, report) ?? [],
    ),
    report,
  );
  refuseProblems(report);

  await lockCatalog(tx);
  // All in one statement, because the triggers of listings lock cards in the order of Postgres too.
  const rows = await tx
    .select()
    .from(cards)
    .where(and(inArray(cards.identityKey, [...listed.keys()]), isNull(cards.sellerId)))
    .orderBy(cards.identityKey)
    .for('no key update'); // waits for a seller who is correcting one of them, and for whoever adds a want for one
  const known = new Map(rows.map((card) => [card.identityKey, card]));
  const conflicts: CatalogImportResult['conflicts'] = [];
  const fresh: CleanCard[] = [];
  const flagged: { id: string; card: CleanCard }[] = [];
  const aside: { old: (typeof rows)[number]; into: (typeof rows)[number] }[] = [];
  let confirmed = 0;
  for (const [key, { row, card }] of listed) {
    const existing = known.get(key);
    if (existing === undefined) {
      fresh.push(card);
      continue;
    }
    const isThis = eq(cards.id, existing.id);
    if (!isSamePlayer(existing, card)) {
      conflicts.push({ row, cardId: existing.id });
      if (existing.source !== FROM_SELLER) continue; // two lists: a person has to look
      const identityKey = `${key}|${existing.id}`;
      await tx.update(cards).set({ identityKey }).where(isThis);
      aside.push({ old: existing, into: { ...existing, identityKey } });
      fresh.push(card);
    } else if (existing.source === FROM_SELLER) {
      const makerCode = card.makerCode ?? existing.makerCode;
      await tx
        .update(cards)
        .set({ ...card, makerCode, source })
        .where(isThis);
      confirmed += 1;
    } else if (CARD_FLAGS.some((flag) => (card[flag] ?? existing[flag]) !== existing[flag])) {
      flagged.push({ id: existing.id, card });
    }
  }
  // A list that is sent again with these columns can change all of its cards, so not one by one.
  const alike = Map.groupBy(flagged, ({ card }) => `${card.isAutograph} ${card.isRookie}`);
  for (const chunk of [...alike.values()].flatMap(inChunks)) {
    const { isAutograph, isRookie } = chunk[0]?.card ?? {};
    const ids = chunk.map(({ id }) => id);
    await tx.update(cards).set({ isAutograph, isRookie }).where(inArray(cards.id, ids));
  }
  for (const chunk of inChunks(fresh)) {
    // A list knows better than an admin that these are two cards.
    const keys = chunk.map(({ identityKey }) => identityKey);
    await tx.delete(cardJoins).where(inArray(cardJoins.identityKey, keys));
    await tx.insert(cards).values(chunk.map((card) => ({ ...card, source })));
  }
  // After all the cards, in the order of all locks.
  await lockWants(
    tx,
    aside.flatMap(({ old, into }) => [old.identityKey, into.identityKey]),
  );
  for (const { old, into } of aside) await moveWants(tx, old, into);
  await writeAudit(tx, {
    actorId: userId,
    action: 'catalog.cards_imported',
    entity: 'user',
    entityId: userId,
    after: { source, added: fresh.length, confirmed, updated: flagged.length },
  });
  return {
    added: fresh.length,
    confirmed,
    updated: flagged.length,
    conflicts,
    joined,
    ...describe(table, report),
  };
}

/** Checklists give each player of a card with several players a line of their own. */
function joinPlayers(readings: readonly Reading[], report: Report) {
  const listed = new Map<string, CardRow>();
  const joined: CatalogImportResult['joined'] = [];
  for (const { row, product } of readings) {
    if (product.card === undefined) continue;
    const { card } = product;
    const first = listed.get(card.identityKey);
    if (first === undefined) {
      listed.set(card.identityKey, { row, card: { ...card } });
      continue;
    }
    if (isSamePlayer(first.card, card)) {
      joinFlags(first, { row, card }, report);
      continue;
    }
    // Lists mark the player, and not the card. So one yes is enough, and a no needs all of them.
    for (const flag of CARD_FLAGS) {
      if (card[flag] !== false) first.card[flag] ||= card[flag];
    }
    const players = first.card.player.split(' / ');
    if (players.some((player) => isSamePlayer({ player }, card))) continue;
    first.card.player = [...players, card.player].join(' / ');
    joined.push({ row, withRow: first.row });
  }
  return { listed, joined };
}
