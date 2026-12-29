import {
  allowsOffers,
  cards,
  type Database,
  isInShownCollection,
  items,
  saleStateNow,
  sealedProducts,
  sellerAccounts,
  users,
} from '@app/db';
import { and, count, desc, eq, isNotNull, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { ViewDependencies } from './deal-views.ts';
import { HttpError } from './errors.ts';
import { loadPublicPhotos } from './photos.ts';

type Reader = Pick<Database, 'select'>;

export const hasCollectionSchema = z
  .boolean()
  .describe('They show a collection, and it has a card: GET /collections/{handle}');

/** What everyone sees of a card in a collection. */
const seen = {
  id: items.id,
  serial: items.serial,
  grader: items.grader,
  grade: items.grade,
  // Without its id: a card that only this person has typed in has no page of its own.
  card: {
    sport: cards.sport,
    brand: cards.brand,
    year: cards.year,
    setName: cards.setName,
    insertName: cards.insertName,
    cardNumber: cards.cardNumber,
    variation: cards.variation,
    parallel: cards.parallel,
    player: cards.player,
    isAutograph: cards.isAutograph,
    isRookie: cards.isRookie,
  },
  sealedProduct: {
    sport: sealedProducts.sport,
    brand: sealedProducts.brand,
    year: sealedProducts.year,
    name: sealedProducts.name,
    boxType: sealedProducts.boxType,
  },
  // One that is coming soon has a page too, but nobody can buy it yet.
  listingId: sql<string | null>`case when ${items.visibility} in ('next_show', 'live')
    then ${items.id} end`,
  // One word for all of it. "On hold" would say that somebody has agreed on it.
  takesOffers: sql<boolean>`(${allowsOffers()} and ${saleStateNow} = 'available')`,
};

/**
 * Never add a column that is not public (AGENTS.md section 9). The number of a slab is not in here: whoever knows a real
 * one could sell a fake with it. The price is only on the page of what is for sale.
 */
const readCards = (db: Reader) =>
  db
    .select(seen)
    .from(items)
    .leftJoin(cards, eq(cards.id, items.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, items.sealedProductId))
    .$dynamic();

const viewCard = <R extends Awaited<ReturnType<typeof readCards>>[number]>({
  grader,
  grade,
  ...card
}: R) => ({ ...card, slab: grader === null ? null : { grader, grade } });

/**
 * A collection that its owner shows, a page of it at a time. One answer for a name that nobody has, for somebody who
 * keeps theirs for themselves, and for somebody who is suspended.
 */
export async function loadCollection(
  { db, storage, onUnavailable }: ViewDependencies,
  handle: string,
  { after, limit }: { after?: string | undefined; limit: number },
) {
  const [owner] = await db
    .select({
      handle: users.handle,
      displayName: users.displayName,
      sellerId: sellerAccounts.id,
    })
    .from(users)
    .innerJoin(sellerAccounts, eq(sellerAccounts.ownerUserId, users.id))
    .where(
      and(eq(users.handle, handle), eq(users.status, 'active'), isNotNull(users.collectionShownAt)),
    );
  if (owner === undefined) {
    throw new HttpError(404, 'not_found', 'There is no such collection');
  }
  const { sellerId, ...publicly } = owner;
  const isTheirs = and(
    eq(items.sellerId, sellerId),
    isNotNull(items.inCollectionSince),
    isInShownCollection(),
  );
  const found = await readCards(db)
    .where(
      and(
        isTheirs,
        after === undefined
          ? undefined
          : // The place is an id, because a time would tell when they got the card. Only of this collection, or the
            // answer would say which of two cards is older.
            sql`(${items.createdAt}, ${items.id}) < (select last.created_at, last.id from app.items last
              where last.id = ${after} and last.seller_id = ${sellerId}
                and ${isInShownCollection(sql`last`)})`,
      ),
    )
    .orderBy(desc(items.createdAt), desc(items.id))
    .limit(limit + 1);
  const page = found.slice(0, limit);
  const wanted = { itemIds: page.map(({ id }) => id), kinds: ['front', 'back'] as const };
  const photos = await loadPublicPhotos(db, storage, wanted, onUnavailable);
  return {
    owner: publicly,
    total: await countCards(db, isTheirs),
    cards: page.map((row) => ({
      ...viewCard(row),
      photos: photos.filter(({ itemId }) => itemId === row.id),
    })),
    next: found.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}

/** One card that everybody sees in a collection now, and whose it is. For a report about it, and for an offer. */
export async function findShownCard(db: Reader, itemId: string) {
  const [card] = await readCards(db).where(and(eq(items.id, itemId), isInShownCollection()));
  if (card === undefined) return undefined;
  const [owner] = await db
    .select({ sellerId: sellerAccounts.id, ownerId: sellerAccounts.ownerUserId })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .where(eq(items.id, itemId));
  return owner && { ...owner, card: viewCard(card) };
}

async function countCards(db: Reader, where: SQL | undefined): Promise<number> {
  const [found] = await db.select({ cards: count() }).from(items).where(where);
  return found?.cards ?? 0;
}

const isShownOf = (userId: string) =>
  and(
    sql`${items.sellerId} = (select id from app.seller_accounts where owner_user_id = ${userId})`,
    isNotNull(items.inCollectionSince),
    isInShownCollection(),
  );

/** How many cards everybody sees of this person. null = there is no such page. */
export async function countShown(db: Reader, userId: string): Promise<{ cards: number } | null> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (user?.status !== 'active' || user.collectionShownAt === null) return null;
  return { cards: await countCards(db, isShownOf(userId)) };
}

/** For a link to it. Nobody is sent to an empty page. */
export const hasShownCollection = async (db: Reader, userId: string): Promise<boolean> =>
  (await countCards(db, isShownOf(userId))) > 0;
