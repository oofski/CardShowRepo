import {
  cards,
  type Database,
  items,
  sealedProducts,
  sellerAccounts,
  type Transaction,
  users,
} from '@app/db';
import {
  type CardIdentity,
  cardIdentityKey,
  cleanCardNumber,
  cleanMakerCode,
  cleanUpc,
  cleanYear,
  compareKey,
  isSamePlayer,
} from '@app/domain';
import { and, asc, eq, exists, ilike, inArray, ne, or, type SQL, sql } from 'drizzle-orm';

import type { Problem } from './errors.ts';

type Reader = Pick<Database, 'select'>;
type NewCard = typeof cards.$inferInsert;
type NewSealedProduct = typeof sealedProducts.$inferInsert;
export type CleanCard = Omit<NewCard, 'source'>;
export type CleanSealedProduct = Omit<NewSealedProduct, 'source'>;

/** A card as someone types it in. */
export type CardInput = Pick<CardIdentity, 'sport' | 'brand' | 'year' | 'setName' | 'player'> & {
  insertName?: string | undefined;
  cardNumber?: string | undefined;
  variation?: string | undefined;
  parallel?: string | undefined;
  makerCode?: string | undefined;
};
export type SealedProductInput = Pick<
  NewSealedProduct,
  'sport' | 'brand' | 'year' | 'name' | 'boxType'
> & { upc?: string | undefined };

/** Who adds something to the catalog, and where it comes from. */
export interface Origin {
  source: string;
  createdBy: string | null;
}
const FROM_SELLER = 'seller';
export const fromSeller = (userId: string): Origin => ({ source: FROM_SELLER, createdBy: userId });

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
    setName: input.setName,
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
 * Finds each card by its key, and adds the ones that are new. Two people can do this at the same moment.
 * Returns the cards by key. A card can have another player than the one that was asked for: see
 * isSamePlayer().
 */
export async function findOrCreateCards(
  tx: Transaction,
  wanted: readonly CleanCard[],
  origin: Origin,
): Promise<Map<string, { id: string; player: string }>> {
  // Sorted, because two transactions that add the same cards in another order would block each other.
  const byKey = new Map(wanted.map((card) => [card.identityKey, card]));
  const keys = [...byKey.keys()].toSorted();
  const found = new Map<string, { id: string; player: string }>();
  for (const chunk of inChunks(keys)) {
    const rows = chunk
      .flatMap((key) => byKey.get(key) ?? [])
      .map((card) => ({ ...card, ...origin }));
    await tx.insert(cards).values(rows).onConflictDoNothing({ target: cards.identityKey });
    const existing = await tx
      .select({ key: cards.identityKey, id: cards.id, player: cards.player })
      .from(cards)
      .where(inArray(cards.identityKey, chunk));
    for (const { key, id, player } of existing) found.set(key, { id, player });
  }
  return found;
}

/**
 * The same for sealed products, by barcode. Returns one result for each, in the same order. One without a
 * barcode cannot be recognised, so it is always new.
 */
export async function findOrCreateSealedProducts(
  tx: Transaction,
  wanted: readonly CleanSealedProduct[],
  origin: Origin,
): Promise<{ id: string; isSame: boolean }[]> {
  const byUpc = new Map(wanted.flatMap((product) => (product.upc ? [[product.upc, product]] : [])));
  const upcs = [...byUpc.keys()].toSorted(); // for the same reason as above
  const found = new Map<string, typeof sealedProducts.$inferSelect>();
  for (const chunk of inChunks(upcs)) {
    const rows = chunk.flatMap((upc) => byUpc.get(upc) ?? []).map((row) => ({ ...row, ...origin }));
    await tx
      .insert(sealedProducts)
      .values(rows)
      .onConflictDoNothing({ target: sealedProducts.upc });
    const existing = await tx
      .select()
      .from(sealedProducts)
      .where(inArray(sealedProducts.upc, chunk));
    for (const product of existing) found.set(product.upc ?? '', product);
  }
  const results: { id: string; isSame: boolean }[] = [];
  for (const product of wanted) {
    const existing = product.upc ? found.get(product.upc) : undefined;
    if (existing === undefined) {
      const [added] = await tx
        .insert(sealedProducts)
        .values({ ...product, ...origin })
        .returning({ id: sealedProducts.id });
      if (added === undefined) throw new Error('The sealed product was not saved');
      results.push({ id: added.id, isSame: true });
    } else {
      const isSame =
        compareKey(existing.name) === compareKey(product.name) &&
        existing.boxType === product.boxType;
      results.push({ id: existing.id, isSame });
    }
  }
  return results;
}

export async function findSealedProduct(db: Reader, upc: string) {
  const [product] = await db.select().from(sealedProducts).where(eq(sealedProducts.upc, upc));
  return product;
}

/** For the person who adds something that the catalog knows by another name. */
export function playerProblems(
  wanted: { player: string },
  existing: { id: string; player: string },
): Problem[] {
  if (isSamePlayer(wanted, existing)) return [];
  return [
    { path: '/card/player', issue: 'other_player' },
    { path: '/cardId', issue: existing.id },
  ];
}

export function boxProblems(found: { id: string; isSame: boolean }): Problem[] {
  if (found.isSame) return [];
  return [
    { path: '/sealedProduct/upc', issue: 'other_product' },
    { path: '/sealedProductId', issue: found.id },
  ];
}

export interface CardFilter {
  sport?: CardIdentity['sport'] | undefined;
  brand?: string | undefined;
  year?: string | undefined;
  setName?: string | undefined;
  cardNumber?: string | undefined;
  player?: string | undefined;
  makerCode?: string | undefined;
  after?: string | undefined;
  limit: number;
}

/**
 * The cards that everyone may see. What a seller typed in stays out until an item with it is published:
 * it could give away a private item, and nobody has looked at the text.
 */
const isPublicCard = (db: Reader): SQL | undefined =>
  or(
    ne(cards.source, FROM_SELLER),
    exists(
      db
        .select({ one: sql`1` })
        .from(items)
        .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
        .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
        .where(
          and(
            eq(items.cardId, cards.id),
            ne(items.visibility, 'private'),
            eq(users.status, 'active'),
          ),
        ),
    ),
  );

export async function listCards(db: Reader, filter: CardFilter) {
  const same = (
    column: typeof cards.brand | typeof cards.setName | typeof cards.cardNumber,
    text: string | undefined,
  ) => (text === undefined ? undefined : sql`lower(${column}) = lower(${text})`);
  return db
    .select()
    .from(cards)
    .where(
      and(
        isPublicCard(db),
        filter.sport === undefined ? undefined : eq(cards.sport, filter.sport),
        filter.makerCode === undefined ? undefined : eq(cards.makerCode, filter.makerCode),
        // 2018 finds the season 2018-19 too.
        filter.year === undefined
          ? undefined
          : ilike(cards.year, `${withoutWildcards(filter.year)}%`),
        filter.player === undefined
          ? undefined
          : ilike(cards.player, `%${withoutWildcards(filter.player)}%`),
        same(cards.brand, filter.brand),
        same(cards.setName, filter.setName),
        same(cards.cardNumber, filter.cardNumber),
        filter.after === undefined ? undefined : sql`${cards.id} > ${filter.after}`,
      ),
    )
    .orderBy(asc(cards.id))
    .limit(filter.limit);
}

export async function findPublicCard(db: Reader, cardId: string) {
  const [card] = await db
    .select()
    .from(cards)
    .where(and(eq(cards.id, cardId), isPublicCard(db)));
  return card;
}

function withoutWildcards(text: string): string {
  return text.replaceAll(/[\\%_]/g, String.raw`\$&`);
}
