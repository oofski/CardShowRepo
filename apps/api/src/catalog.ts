import { cards, type Database, items, sealedProducts, type Transaction } from '@app/db';
import {
  type CardIdentity,
  cardIdentityKey,
  cleanCardNumber,
  cleanMakerCode,
  cleanSetName,
  cleanUpc,
  cleanYear,
  compareKey,
  isSamePlayer,
} from '@app/domain';
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';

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
  return { ...card, makerCode: makerCode ?? null, identityKey: cardIdentityKey(card) };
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
  return { ...input, year: year ?? '', upc: upc ?? null };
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
  const found = new Map<string, Pick<CardRow, 'id' | 'player'>>();
  const columns = { key: cards.identityKey, id: cards.id, player: cards.player };
  // Sorted, because two transactions that add the same cards in another order would block each other.
  for (const chunk of inChunks([...byKey.keys()].toSorted())) {
    const shared = await tx
      .select(columns)
      .from(cards)
      .where(and(inArray(cards.identityKey, chunk), isNull(cards.sellerId)));
    for (const { key, ...card } of shared) found.set(key, card);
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
  const found = new Map<string | null, SealedProductRow>();
  for (const chunk of inChunks([...byUpc.keys()].toSorted())) {
    const shared = await tx
      .select()
      .from(sealedProducts)
      .where(and(inArray(sealedProducts.upc, chunk), isNull(sealedProducts.sellerId)));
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

/** What a seller may use or see: the catalog for everyone, and what they typed in themselves. */
const visibleTo = (sellerId: string, { sellerId: owner }: typeof cards | typeof sealedProducts) =>
  or(isNull(owner), eq(owner, sellerId));

export async function isKnownCard(db: Reader, sellerId: string, cardId: string): Promise<boolean> {
  const rows = await db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.id, cardId), visibleTo(sellerId, cards)));
  return rows.length === 1;
}

export async function findSealedProduct(
  db: Reader,
  sellerId: string,
  by: { id: string } | { upc: string },
): Promise<SealedProductRow | undefined> {
  const [product] = await db
    .select()
    .from(sealedProducts)
    .where(
      and(
        'id' in by ? eq(sealedProducts.id, by.id) : eq(sealedProducts.upc, by.upc),
        visibleTo(sellerId, sealedProducts),
      ),
    )
    .orderBy(sql`${sealedProducts.sellerId} nulls first`)
    .limit(1);
  return product;
}

/** For the person who adds a card whose number the catalog has with another player. */
export function playerProblems(
  wanted: { player: string },
  existing: Pick<CardRow, 'id' | 'player'>,
): Problem[] {
  if (isSamePlayer(wanted, existing)) return [];
  return [
    { path: '/card/player', issue: 'other_player', known: existing.player },
    { path: '/cardId', issue: existing.id },
  ];
}

/** Whether a barcode stands for the same box. The name can be worded in many ways, but not the rest. */
export function compareBoxes(
  wanted: CleanSealedProduct,
  existing: SealedProductRow,
): 'same' | 'other_name' | 'other_box' {
  const isSameBox =
    wanted.boxType === existing.boxType &&
    wanted.sport === existing.sport &&
    wanted.year.slice(0, 4) === existing.year.slice(0, 4);
  if (!isSameBox) return 'other_box';
  const name = ({ brand, name: text }: { brand: string; name: string }) => compareKey(brand + text);
  return name(wanted) === name(existing) ? 'same' : 'other_name';
}

export function boxProblems({ id, brand, year, name, boxType }: SealedProductRow): Problem[] {
  return [
    {
      path: '/sealedProduct/upc',
      issue: 'other_product',
      known: `${year} ${brand} ${name} (${boxType})`,
    },
    { path: '/sealedProductId', issue: id },
  ];
}

/**
 * Lets a seller correct what they typed in, as long as nobody else uses it. For one card this also works
 * when the player changes. false = it stays as it is.
 */
export async function correctCard(
  tx: Transaction,
  sellerId: string,
  cardId: string,
  card: CleanCard,
): Promise<boolean> {
  const [row] = await tx.select().from(cards).where(eq(cards.id, cardId)).for('update');
  if (row?.source !== FROM_SELLER || row.identityKey !== card.identityKey) return false;
  const others = and(eq(items.cardId, cardId), ne(items.sellerId, sellerId));
  if ((await tx.$count(items, others)) > 0) return false;
  await tx
    .update(cards)
    .set({ ...card, makerCode: card.makerCode ?? row.makerCode })
    .where(eq(cards.id, cardId));
  return true;
}

export async function correctSealedProduct(
  tx: Transaction,
  sellerId: string,
  sealedProductId: string,
  product: CleanSealedProduct,
): Promise<boolean> {
  const isThis = eq(sealedProducts.id, sealedProductId);
  const [row] = await tx.select().from(sealedProducts).where(isThis).for('update');
  if (row?.source !== FROM_SELLER || row.upc !== (product.upc ?? null)) return false;
  const others = and(eq(items.sealedProductId, sealedProductId), ne(items.sellerId, sellerId));
  if ((await tx.$count(items, others)) > 0) return false;
  await tx.update(sealedProducts).set(product).where(isThis);
  return true;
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
  const sharedCards = await tx
    .select()
    .from(cards)
    .where(and(inArray(cards.identityKey, keys), isNull(cards.sellerId)));
  const upcs = hiddenBoxes.flatMap((box) => box.upc ?? []);
  const sharedBoxes = await tx
    .select()
    .from(sealedProducts)
    .where(and(inArray(sealedProducts.upc, upcs), isNull(sealedProducts.sellerId)));
  return {
    cards: hiddenCards.map((row) => ({
      row,
      shared: sharedCards.find((card) => card.identityKey === row.identityKey),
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
        : box?.shared !== undefined && compareBoxes(box.row, box.shared) === 'other_box'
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
    await tx.update(items).set({ cardId: shared.id }).where(eq(items.cardId, row.id));
    await tx.delete(cards).where(eq(cards.id, row.id));
  }
  for (const { row, shared } of hidden.boxes) {
    if (shared === undefined) continue;
    const { id: sealedProductId } = shared;
    await tx.update(items).set({ sealedProductId }).where(eq(items.sealedProductId, row.id));
    await tx.delete(sealedProducts).where(eq(sealedProducts.id, row.id));
  }
}
