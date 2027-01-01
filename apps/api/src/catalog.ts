import {
  bids,
  cardJoins,
  cards,
  closeBidsFor,
  type Database,
  items,
  saleStateNow,
  sealedProducts,
  type Transaction,
} from '@app/db';
import {
  BOX_NAMES,
  boxWords,
  type CardIdentity,
  cardIdentityKey,
  cardWords,
  cleanCardNumber,
  cleanMakerCode,
  cleanSetName,
  cleanUpc,
  cleanYear,
  compareKey,
  countExtraWords,
  isSamePlayer,
} from '@app/domain';
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';

import type { Problem } from './errors.ts';

type Reader = Pick<Database, 'select'>;
type CardRow = typeof cards.$inferSelect;
type SealedProductRow = typeof sealedProducts.$inferSelect;
type WhoseColumns = 'source' | 'sellerId' | 'createdBy';
export type CleanCard = Omit<typeof cards.$inferInsert, WhoseColumns>;
export type CleanSealedProduct = Omit<typeof sealedProducts.$inferInsert, WhoseColumns>;

/** A card as someone types it in. */
export type CardInput = Pick<CardIdentity, 'sport' | 'brand' | 'year' | 'setName' | 'player'> & {
  insertName?: string | undefined;
  cardNumber?: string | undefined;
  variation?: string | undefined;
  parallel?: string | undefined;
  makerCode?: string | undefined;
  isAutograph?: boolean | null | undefined;
  isRookie?: boolean | null | undefined;
};
export type SealedProductInput = Pick<
  CleanSealedProduct,
  'sport' | 'brand' | 'year' | 'name' | 'boxType'
> & { upc?: string | undefined };

/** The person who does something for a seller. */
export interface Author {
  sellerId: string;
  userId: string;
}

/** What people say about a card. It never tells two cards apart, and a name never proves it. */
export const CARD_FLAGS = ['isAutograph', 'isRookie'] as const;

/** The source of what a seller typed in. Everything else comes from a list that an admin imported. */
export const FROM_SELLER = 'seller';

/** Postgres takes 65,535 values in one statement. */
const ROWS_PER_STATEMENT = 1_000;
export function inChunks<T>(rows: readonly T[]): T[][] {
  const count = Math.ceil(rows.length / ROWS_PER_STATEMENT);
  return Array.from({ length: count }, (_, index) =>
    rows.slice(index * ROWS_PER_STATEMENT, (index + 1) * ROWS_PER_STATEMENT),
  );
}

/** Adds what is wrong to problems. The result is only usable when nothing was added. */
export function cleanCard(input: CardInput, path: string, problems: Problem[]): CleanCard {
  const year = cleanYear(input.year);
  if (year === undefined) problems.push({ path: `${path}/year`, issue: 'not_a_year' });
  const makerCode = input.makerCode === undefined ? undefined : cleanMakerCode(input.makerCode);
  if (input.makerCode !== undefined && makerCode === undefined) {
    problems.push({ path: `${path}/makerCode`, issue: 'not_a_maker_code' });
  }
  const card = {
    sport: input.sport,
    brand: input.brand,
    year: year ?? '',
    setName: cleanSetName(input.setName, year ?? '', input.brand),
    insertName: input.insertName ?? '',
    cardNumber: cleanCardNumber(input.cardNumber ?? ''),
    variation: input.variation ?? '',
    parallel: input.parallel ?? '',
    player: input.player,
  };
  return {
    ...card,
    makerCode: makerCode ?? null,
    // Not null when it was left out: an update then keeps what the card has.
    isAutograph: input.isAutograph,
    isRookie: input.isRookie,
    identityKey: cardIdentityKey(card),
    searchWords: cardWords(card),
    extraWords: countExtraWords(card),
  };
}

export function cleanSealedProduct(
  input: SealedProductInput,
  path: string,
  problems: Problem[],
): CleanSealedProduct {
  const year = cleanYear(input.year);
  if (year === undefined) problems.push({ path: `${path}/year`, issue: 'not_a_year' });
  const upc = input.upc === undefined ? undefined : cleanUpc(input.upc);
  if (input.upc !== undefined && upc === undefined) {
    problems.push({ path: `${path}/upc`, issue: 'not_a_upc' });
  }
  const product = { ...input, year: year ?? '', upc: upc ?? null };
  return { ...product, searchWords: boxWords(product) };
}

/**
 * The cards of the catalog for everyone with these keys. A card that an admin has joined to another one gives the
 * other one. All in one statement and in one order, because others lock cards too. It waits for someone who is
 * correcting one of them, and then sees the new text.
 */
async function lockShared(tx: Transaction, keys: readonly string[]): Promise<Map<string, CardRow>> {
  const joins = await tx
    .select({ key: cardJoins.identityKey, cardId: cardJoins.intoCardId })
    .from(cardJoins)
    .where(inArray(cardJoins.identityKey, [...keys]));
  const isWanted = or(
    inArray(cards.identityKey, [...keys]),
    inArray(
      cards.id,
      joins.map(({ cardId }) => cardId),
    ),
  );
  // A card that has another name by then is not found, but stays locked. Whoever publishes waits for the catalog
  // next, and the admin who has that can be waiting for this card. So nothing is held when nothing was found.
  await tx.execute(sql`savepoint before_cards`);
  const rows = await tx
    .select()
    .from(cards)
    .where(and(isNull(cards.sellerId), isWanted))
    .orderBy(cards.identityKey)
    .for('key share');
  if (rows.length === 0) await tx.execute(sql`rollback to savepoint before_cards`);
  const found = new Map(rows.map((card) => [card.identityKey, card]));
  for (const { key, cardId } of joins) {
    const card = rows.find(({ id }) => id === cardId);
    if (card !== undefined && !found.has(key)) found.set(key, card);
  }
  return found;
}

/**
 * Finds each card in the catalog for everyone, or among what this seller typed in before. Adds the rest,
 * for this seller only: others must not learn from the catalog what someone has at home.
 *
 * Returns the cards by key. A card can have another player than the one that was asked for: see
 * playerProblems().
 */
export async function findOrCreateCards(
  tx: Transaction,
  wanted: readonly CleanCard[],
  { sellerId, userId }: Author,
): Promise<Map<string, Pick<CardRow, 'id' | 'player'>>> {
  const byKey = new Map(wanted.map((card) => [card.identityKey, card]));
  await forgetUnusedCards(tx, visibleTo(sellerId, cards), [...byKey.keys()]);
  const found = new Map<string, Pick<CardRow, 'id' | 'player'>>();
  const columns = { key: cards.identityKey, id: cards.id, player: cards.player };
  // Sorted, because two transactions that add the same cards in another order would block each other.
  for (const chunk of inChunks([...byKey.keys()].toSorted())) {
    for (const [key, card] of await lockShared(tx, chunk)) found.set(key, card);
    const missing = chunk.filter((key) => !found.has(key));
    if (missing.length === 0) continue;
    const typed = missing.flatMap((key) => byKey.get(key) ?? []);
    await tx
      .insert(cards)
      .values(typed.map((card) => ({ ...card, source: FROM_SELLER, sellerId, createdBy: userId })))
      .onConflictDoNothing();
    const own = await tx
      .select(columns)
      .from(cards)
      .where(and(inArray(cards.identityKey, missing), eq(cards.sellerId, sellerId)));
    for (const { key, ...card } of own) found.set(key, card);
  }
  return found;
}

/**
 * The same for sealed products, by barcode. Returns one for each, in the same order. One without a barcode
 * cannot be recognised, so it is always new.
 */
export async function findOrCreateSealedProducts(
  tx: Transaction,
  wanted: readonly CleanSealedProduct[],
  { sellerId, userId }: Author,
): Promise<SealedProductRow[]> {
  const own = { source: FROM_SELLER, sellerId, createdBy: userId };
  const byUpc = new Map(wanted.flatMap((product) => (product.upc ? [[product.upc, product]] : [])));
  await forgetUnusedBoxes(tx, visibleTo(sellerId, sealedProducts), [...byUpc.keys()]);
  const found = new Map<string | null, SealedProductRow>();
  for (const chunk of inChunks([...byUpc.keys()].toSorted())) {
    const shared = await tx
      .select()
      .from(sealedProducts)
      .where(and(inArray(sealedProducts.upc, chunk), isNull(sealedProducts.sellerId)))
      .orderBy(sealedProducts.upc)
      .for('key share');
    for (const product of shared) found.set(product.upc, product);
    const missing = chunk.filter((upc) => !found.has(upc));
    if (missing.length === 0) continue;
    const typed = missing.flatMap((upc) => byUpc.get(upc) ?? []);
    await tx
      .insert(sealedProducts)
      .values(typed.map((product) => ({ ...product, ...own })))
      .onConflictDoNothing();
    const existing = await tx
      .select()
      .from(sealedProducts)
      .where(and(inArray(sealedProducts.upc, missing), eq(sealedProducts.sellerId, sellerId)));
    for (const product of existing) found.set(product.upc, product);
  }
  const results: SealedProductRow[] = [];
  for (const product of wanted) {
    const existing = product.upc ? found.get(product.upc) : undefined;
    if (existing !== undefined) {
      results.push(existing);
      continue;
    }
    const [added] = await tx
      .insert(sealedProducts)
      .values({ ...product, ...own })
      .returning();
    if (added === undefined) throw new Error('The sealed product was not saved');
    results.push(added);
  }
  return results;
}

/**
 * Deletes what sellers typed in and no item uses any more. Otherwise a mistake would keep the number taken
 * after its item is gone. It is deleted and not changed, because someone may still hold its id.
 */
async function forgetUnusedCards(
  tx: Transaction,
  whose: SQL | undefined,
  keys: readonly string[],
): Promise<void> {
  const isUsed = tx
    .select({ one: sql`1` })
    .from(items)
    .where(eq(items.cardId, cards.id));
  const isBidOn = tx
    .select({ one: sql`1` })
    .from(bids)
    .where(eq(bids.cardId, cards.id));
  for (const chunk of inChunks(keys)) {
    const isKey = inArray(cards.identityKey, chunk);
    await forgetRows(
      tx,
      cards,
      and(isKey, eq(cards.source, FROM_SELLER), whose, notExists(isUsed), notExists(isBidOn)),
    );
  }
}

async function forgetUnusedBoxes(
  tx: Transaction,
  whose: SQL | undefined,
  upcs: readonly string[],
): Promise<void> {
  const isUsed = tx
    .select({ one: sql`1` })
    .from(items)
    .where(eq(items.sealedProductId, sealedProducts.id));
  const isBidOn = tx
    .select({ one: sql`1` })
    .from(bids)
    .where(eq(bids.sealedProductId, sealedProducts.id));
  for (const chunk of inChunks(upcs)) {
    const isUpc = inArray(sealedProducts.upc, chunk);
    const isTyped = eq(sealedProducts.source, FROM_SELLER);
    await forgetRows(
      tx,
      sealedProducts,
      and(isUpc, isTyped, whose, notExists(isUsed), notExists(isBidOn)),
    );
  }
}

/**
 * Two rules keep this from blocking others for good. Before rows of the catalog for everyone it takes the
 * lock of the catalog, like everyone who publishes. And it skips a row that someone holds, because they are
 * about to use it.
 *
 * What only this seller sees needs no lock of the catalog. A correction can hold a shared card here that a
 * publisher waits for. That card is in use, so there is no unused one with its number to lock the catalog for.
 */
async function forgetRows(
  tx: Transaction,
  table: typeof cards | typeof sealedProducts,
  unused: SQL | undefined,
): Promise<void> {
  if ((await tx.$count(table, unused)) === 0) return; // almost always
  const hasShared = (await tx.$count(table, and(unused, isNull(table.sellerId)))) > 0;
  if (hasShared) await lockCatalog(tx);
  const isUnused = hasShared ? unused : and(unused, isNotNull(table.sellerId));
  const rows = await tx
    .select({ id: table.id })
    .from(table)
    .where(isUnused)
    .for('update', { skipLocked: true });
  if (rows.length === 0) return;
  const ids = rows.map((row) => row.id);
  // Checked again: an item can have been saved between the search and the lock.
  await tx.delete(table).where(and(inArray(table.id, ids), isUnused));
}

/** What a seller may use or see: the catalog for everyone, and what they typed in themselves. */
const visibleTo = (sellerId: string, { sellerId: owner }: typeof cards | typeof sealedProducts) =>
  or(isNull(owner), eq(owner, sellerId));

/** The card with this id, or the one that it was joined to. */
export const isCard = (cardId: string) =>
  sql`${cards.id} = coalesce((select into_card_id from app.card_joins where id = ${cardId}), ${cardId})`;

/** The card with this id, if the seller may use it. Nobody can delete it before the transaction ends. */
export async function findCard(
  tx: Transaction,
  sellerId: string,
  cardId: string,
): Promise<CardRow | undefined> {
  return againIfJoined(async () => {
    const [card] = await tx
      .select()
      .from(cards)
      .where(and(isCard(cardId), visibleTo(sellerId, cards)))
      .for('key share');
    return card;
  });
}

/**
 * Looks again when a query with isCard() and a lock finds nothing. It may have waited for an admin who joined the card
 * to another one at this moment. Only a query that begins after that can see the join. The other one can go to a third
 * one just then, so it looks three times.
 */
export const againIfJoined = async (
  find: () => Promise<CardRow | undefined>,
): Promise<CardRow | undefined> => (await find()) ?? (await find()) ?? (await find());

/** The same for a box. */
export async function findBox(
  tx: Transaction,
  sellerId: string,
  sealedProductId: string,
): Promise<SealedProductRow | undefined> {
  const [box] = await tx
    .select()
    .from(sealedProducts)
    .where(and(eq(sealedProducts.id, sealedProductId), visibleTo(sellerId, sealedProducts)))
    .for('key share');
  return box;
}

export async function findBoxByUpc(
  db: Reader,
  sellerId: string,
  upc: string,
): Promise<SealedProductRow | undefined> {
  const [product] = await db
    .select()
    .from(sealedProducts)
    .where(and(eq(sealedProducts.upc, upc), visibleTo(sellerId, sealedProducts)))
    .orderBy(sql`${sealedProducts.sellerId} nulls first`)
    .limit(1);
  return product;
}

/** For the person who adds a card whose number the catalog has with another player. */
export function playerProblems(
  wanted: Pick<CardIdentity, 'player' | 'cardNumber'>,
  existing: Pick<CardRow, 'id' | 'player'>,
): Problem[] {
  // Without a number the player is what it was found by: an admin has joined the two names.
  if (wanted.cardNumber === '' || isSamePlayer(wanted, existing)) return [];
  return [
    { path: '/card/player', issue: 'other_player', known: existing.player },
    { path: '/cardId', issue: existing.id },
  ];
}

/**
 * The id that this card has for everybody. A card that only one seller has typed in has a row of its own, so it is that
 * of the shared card with the same number, or of the one that it was joined to. Its own id when there is none, or when
 * that is another player. Never say in an answer which one it was: the seller has not chosen it.
 */
export async function sharedIdOf(db: Reader, card: CardRow): Promise<string> {
  if (card.sellerId === null) return card.id;
  const { identityKey: key } = card;
  const isListed = eq(cards.identityKey, key);
  const isJoined = sql`${cards.id} = (select ${cardJoins.intoCardId} from ${cardJoins} where ${cardJoins.identityKey} = ${key})`;
  const [shared] = await db
    .select({ id: cards.id, player: cards.player })
    .from(cards)
    .where(and(isNull(cards.sellerId), or(isListed, isJoined)))
    .orderBy(desc(isListed)) // as in lockShared()
    .limit(1);
  const isIt = shared !== undefined && playerProblems(card, shared).length === 0;
  return isIt ? shared.id : card.id;
}

/** Whether a barcode stands for the same box. The name can be worded in many ways, but not the rest. */
export function compareBoxes(
  wanted: CleanSealedProduct,
  existing: CleanSealedProduct,
): 'same' | 'other_name' | 'other_box' {
  const isSameBox =
    wanted.boxType === existing.boxType &&
    wanted.sport === existing.sport &&
    wanted.year.slice(0, 4) === existing.year.slice(0, 4);
  if (!isSameBox) return 'other_box';
  const name = ({ brand, name: text }: { brand: string; name: string }) => compareKey(brand + text);
  return name(wanted) === name(existing) ? 'same' : 'other_name';
}

/** Which box it is, for a comparison by us. Its words stay as they are, see describeCard(). To read there is nameBox(). */
export const describeBox = ({ brand, year, name, boxType }: CleanSealedProduct): string =>
  `${year} ${brand} ${name} (${boxType})`;

/** The same for somebody who has to see what differs, so with every word that was typed: 2024 Topps Topps Chrome (Hobby box). */
export const spellBox = ({ brand, year, name, boxType }: CleanSealedProduct): string =>
  `${year} ${brand} ${name} (${BOX_NAMES[boxType]})`;

/**
 * The name of a box for whoever buys or sells it: 2024 Topps Chrome Hobby box. Never compare it. Many people type the brand
 * into the name too, and the kind or the first word of it, and nobody wants to read them twice.
 */
export function nameBox({ brand, year, name, boxType }: CleanSealedProduct): string {
  const isTwice = `${name} `.toLowerCase().startsWith(`${brand} `.toLowerCase());
  const whole = [year, ...(isTwice ? [] : [brand]), name].join(' ');
  if (boxType === 'other') return whole;
  const kind = BOX_NAMES[boxType];
  const endsWith = (words: string) => ` ${name}`.toLowerCase().endsWith(` ${words}`.toLowerCase());
  if (endsWith(kind)) return whole;
  const [first = '', ...rest] = kind.split(' ');
  return [whole, ...(endsWith(first) ? rest : [kind])].join(' ');
}

/**
 * Which card it is, for a comparison, for the file of an import and for the history. A base card says so: without a
 * number its name would only be how that of its parallels begins. The words stay as they are, because they are
 * compared with what is stored since the first offers. For somebody who only reads it there is nameCard().
 */
export function describeCard(card: Omit<CardIdentity, 'sport'>): string {
  const { year, brand, setName, insertName, cardNumber, player, variation, parallel } = card;
  const kind = [insertName, variation, parallel].filter((name) => name !== '').join(', ');
  const number = cardNumber === '' ? '' : ` #${cardNumber}`;
  return `${year} ${brand} ${setName}${number} ${player} (${kind || 'base'})`;
}

/** What a name can have besides the card itself. */
interface Copy {
  serial?: string | null;
  grader?: string | null;
  grade?: string | null;
}

/**
 * The name of a card as collectors say it, for whoever buys or sells it: 2024 Topps Chrome Shohei Ohtani Gold RC #1
 * 22/50, PSA 10. Never compare it: a base card does not say that it is one, and a list can add later that a card is a
 * rookie. That is what describeCard() is for.
 */
export function nameCard(
  card: Omit<CardIdentity, 'sport'> & { isRookie?: boolean | null },
  { serial, grader, grade }: Copy = {},
): string {
  const { year, brand, setName, insertName, cardNumber, player, variation, parallel } = card;
  const words = [
    year,
    brand,
    setName === brand ? '' : setName, // as in the lists of the app: 2024 Topps
    player,
    insertName,
    variation,
    parallel,
    card.isRookie ? 'RC' : '',
    cardNumber && `#${cardNumber}`,
    serial,
  ];
  const slab = [grader, grade].filter(Boolean).join(' ');
  return [words.filter(Boolean).join(' '), slab].filter(Boolean).join(', ');
}

export const boxProblems = (known: SealedProductRow): Problem[] => [
  { path: '/sealedProduct/upc', issue: 'other_product', known: spellBox(known) },
  { path: '/sealedProductId', issue: known.id },
];

/**
 * Lets a seller correct what they typed in, as long as nobody else uses it and none of their own items with
 * it is reserved or sold. false = it stays as it is. Only a row that can be corrected is locked, because
 * others wait for the rest while they hold the catalog.
 *
 * The wants for it stay as they are: see moveWants().
 */
export async function correctCard(
  tx: Transaction,
  { sellerId, userId }: Author,
  cardId: string,
  card: CleanCard,
): Promise<boolean> {
  // A checklist can have taken the number. Then this card stands next to it with a key of its own (see
  // importCards), and its form can still be saved.
  const asideKey = `${card.identityKey}|${cardId}`;
  const [present] = await tx.select().from(cards).where(eq(cards.id, cardId));
  const isAside = present?.identityKey === asideKey && isSamePlayer(present, card);
  const identityKey = isAside ? asideKey : card.identityKey;
  const canChange = and(
    eq(cards.id, cardId),
    eq(cards.source, FROM_SELLER),
    eq(cards.identityKey, identityKey),
  );
  const [row] = await tx.select().from(cards).where(canChange).for('update');
  if (row === undefined || (await isUsedElsewhere(tx, sellerId, eq(items.cardId, cardId)))) {
    return isAside;
  }
  await tx
    .update(cards)
    .set({ ...card, identityKey, makerCode: card.makerCode ?? row.makerCode })
    .where(eq(cards.id, cardId));
  if (!isSameText(describeCard(row), describeCard(card))) {
    await closeBidsFor(tx, userId, { cardId });
  }
  return true;
}

/** Capitals and accents are only spelling. */
export const isSameText = (a: string, b: string) =>
  a.localeCompare(b, 'en', { sensitivity: 'base' }) === 0;

export async function correctSealedProduct(
  tx: Transaction,
  { sellerId, userId }: Author,
  sealedProductId: string,
  product: CleanSealedProduct,
): Promise<boolean> {
  const isThis = eq(sealedProducts.id, sealedProductId);
  const canChange = and(
    isThis,
    eq(sealedProducts.source, FROM_SELLER),
    product.upc ? eq(sealedProducts.upc, product.upc) : isNull(sealedProducts.upc),
  );
  // A box that stays as it is must not stay locked. Without a barcode the seller gets a new one instead, and
  // publishing that waits for the lock of the catalog. Someone who has it can be waiting for this box.
  await tx.execute(sql`savepoint before_box`);
  const [row] = await tx.select().from(sealedProducts).where(canChange).for('update');
  const use = eq(items.sealedProductId, sealedProductId);
  if (row === undefined || (await isUsedElsewhere(tx, sellerId, use))) {
    await tx.execute(sql`rollback to savepoint before_box`);
    return false;
  }
  await tx.update(sealedProducts).set(product).where(isThis);
  if (row.sport !== product.sport || !isSameText(describeBox(row), describeBox(product))) {
    await closeBidsFor(tx, userId, { sealedProductId });
  }
  return true;
}

/** By another seller, or in an item that someone has bought. */
async function isUsedElsewhere(tx: Transaction, sellerId: string, use: SQL): Promise<boolean> {
  const others = or(ne(items.sellerId, sellerId), ne(saleStateNow, 'available'));
  return (await tx.$count(items, and(use, others))) > 0;
}

/** Any constant. Everything that adds to the catalog for everyone does so one after the other. */
const CATALOG_LOCK = '5203377145019264';
export async function lockCatalog(tx: Transaction): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${CATALOG_LOCK}::bigint)`);
}

export type Product = Pick<typeof items.$inferSelect, 'id' | 'cardId' | 'sealedProductId'>;

/** What this seller typed in, next to what the catalog for everyone has under the same number. */
interface Hidden {
  cards: { row: CardRow; shared: CardRow | undefined }[];
  boxes: { row: SealedProductRow; shared: SealedProductRow | undefined }[];
}

async function findHidden(
  tx: Transaction,
  sellerId: string,
  products: readonly Product[],
): Promise<Hidden> {
  const cardIds = products.flatMap(({ cardId }) => cardId ?? []);
  const boxIds = products.flatMap(({ sealedProductId }) => sealedProductId ?? []);
  const hiddenCards = await tx
    .select()
    .from(cards)
    .where(and(inArray(cards.id, cardIds), eq(cards.sellerId, sellerId)));
  const hiddenBoxes = await tx
    .select()
    .from(sealedProducts)
    .where(and(inArray(sealedProducts.id, boxIds), eq(sealedProducts.sellerId, sellerId)));
  if (hiddenCards.length + hiddenBoxes.length === 0) return { cards: [], boxes: [] };

  await lockCatalog(tx);
  const keys = hiddenCards.map((card) => card.identityKey);
  const upcs = hiddenBoxes.flatMap((box) => box.upc ?? []);
  // Not those of the seller: the item that is being published may not point to its new card yet.
  await forgetUnusedCards(tx, isNull(cards.sellerId), keys);
  await forgetUnusedBoxes(tx, isNull(sealedProducts.sellerId), upcs);
  const sharedCards = await lockShared(tx, keys);
  const sharedBoxes = await tx
    .select()
    .from(sealedProducts)
    .where(and(inArray(sealedProducts.upc, upcs), isNull(sealedProducts.sellerId)))
    .orderBy(sealedProducts.upc)
    .for('key share');
  return {
    cards: hiddenCards.map((row) => ({
      row,
      shared: sharedCards.get(row.identityKey),
    })),
    boxes: hiddenBoxes.map((row) => ({
      row,
      shared: sharedBoxes.find((box) => box.upc === row.upc),
    })),
  };
}

/**
 * Which items cannot be published yet, because the catalog knows another player or box under the number
 * that the seller typed in. The seller has to say which one it is.
 */
export async function findCatalogConflicts(
  tx: Transaction,
  sellerId: string,
  products: readonly Product[],
): Promise<Map<string, Problem[]>> {
  const hidden = await findHidden(tx, sellerId, products);
  const conflicts = new Map<string, Problem[]>();
  for (const { id, cardId, sealedProductId } of products) {
    const card = hidden.cards.find(({ row }) => row.id === cardId);
    const box = hidden.boxes.find(({ row }) => row.id === sealedProductId);
    const problems =
      card?.shared !== undefined
        ? playerProblems(card.row, card.shared)
        : box?.shared !== undefined && compareBoxes(box.row, box.shared) !== 'same'
          ? boxProblems(box.shared)
          : [];
    if (problems.length > 0) conflicts.set(id, problems);
  }
  return conflicts;
}

/**
 * Moves what the seller typed in for these items to the catalog for everyone, because they are being
 * published. Call findCatalogConflicts() first. Where the catalog has the card already, all items of the
 * seller go over to that one.
 */
export async function shareProducts(
  tx: Transaction,
  sellerId: string,
  products: readonly Product[],
): Promise<void> {
  const hidden = await findHidden(tx, sellerId, products);
  // Also for the other items with the same card: someone can have them open.
  const nextVersion = sql`${items.version} + 1`;
  const newCards = hidden.cards.filter(({ shared }) => shared === undefined);
  const newBoxes = hidden.boxes.filter(({ shared }) => shared === undefined);
  await tx
    .update(cards)
    .set({ sellerId: null })
    .where(
      inArray(
        cards.id,
        newCards.map(({ row }) => row.id),
      ),
    );
  await tx
    .update(sealedProducts)
    .set({ sellerId: null })
    .where(
      inArray(
        sealedProducts.id,
        newBoxes.map(({ row }) => row.id),
      ),
    );
  for (const { row, shared } of hidden.cards) {
    if (shared === undefined) continue;
    await tx
      .update(items)
      .set({ cardId: shared.id, version: nextVersion })
      .where(eq(items.cardId, row.id));
    await tx.delete(cards).where(eq(cards.id, row.id));
  }
  for (const { row, shared } of hidden.boxes) {
    if (shared === undefined) continue;
    const { id: sealedProductId } = shared;
    await tx
      .update(items)
      .set({ sealedProductId, version: nextVersion })
      .where(eq(items.sealedProductId, row.id));
    await tx.delete(sealedProducts).where(eq(sealedProducts.id, row.id));
  }
}
