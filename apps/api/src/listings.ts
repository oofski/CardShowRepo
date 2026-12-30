import { businessConfig } from '@app/config';
import {
  cards,
  type Database,
  isHeld,
  items,
  itemWatchers,
  listings,
  publicBooths,
  sealedProducts,
  sellerAccounts,
  shows,
  users,
} from '@app/db';
import type { Visibility } from '@app/domain';
import { and, asc, eq, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { ViewDependencies } from './deal-views.ts';
import { HttpError } from './errors.ts';
import { loadPublicPhotos } from './photos.ts';
import { hasShownCollection } from './public-collections.ts';
import { loadRatings } from './ratings.ts';

type Reader = Pick<Database, 'select'>;

/** Nothing private is ever listed: see app.is_listed() in the migration. */
type PublicVisibility = Exclude<Visibility, 'private'>;

/** From this level on a seller can sell online (TRUST-2). */
export const SHIPS_FROM_LEVEL = 2;

export const listing = alias(listings, 'listing');

/** The seller keeps it for their next show. */
export const isForNextShow = sql`${listing.words} @@ '''=next_show'''`;

/**
 * What is at a public booth: everything that its seller has published, but what is kept for the next show
 * only at the next show. Every list and every count of the items of a booth uses this.
 *
 * Postgres asks an "or" from left to right, and which show is the next one takes a query of its own.
 */
export const isAtBooth = sql`${publicBooths.sellerId} = ${listing.sellerId}
  and (not ${isForNextShow} or ${publicBooths.isNext})`;

/** What stands next to a booth. */
const boothShow = {
  id: shows.id,
  name: shows.name,
  startsAt: shows.startsAt,
  endsAt: shows.endsAt,
  timeZone: shows.timeZone,
};

/**
 * What everyone may see of these items, in the same order. It reads the real tables and not what the search
 * found, so an item that was taken down a moment ago is missing.
 */
export async function loadListings(db: Reader, itemIds: readonly string[]) {
  const found = await readListings(db, itemIds);
  // The number of a slab is only on its page, so that no list hands out thousands of real ones for fakes.
  return found.map(({ certNumber: _certNumber, ownerId: _ownerId, ...listed }) => listed);
}

/** The same with their photo, for the search and every other list. */
export async function loadTiles(
  { db, storage, onUnavailable }: ViewDependencies,
  itemIds: readonly string[],
) {
  const tiles = await loadListings(db, itemIds);
  const wanted = { itemIds: tiles.map(({ id }) => id), kinds: ['front'] as const };
  const fronts = await loadPublicPhotos(db, storage, wanted, onUnavailable);
  return tiles.map((tile) => ({
    ...tile,
    photo: fronts.find((photo) => photo.itemId === tile.id) ?? null,
  }));
}

/**
 * Where the seller of each of these items is with it at this moment, at a show that is on. For the two sides of a deal:
 * the rule is that of isAtBooth, but it asks the item and not the listing. A hold goes on when we take an item down, and
 * where the two meet stays the same.
 */
export async function loadBoothsNow(db: Reader, itemIds: readonly string[]) {
  if (itemIds.length === 0) return [];
  return db
    .select({
      itemId: items.id,
      booth: {
        id: publicBooths.id,
        tableNumber: publicBooths.tableNumber,
        isConfirmed: publicBooths.isConfirmed,
      },
      show: boothShow,
    })
    .from(items)
    .innerJoin(
      publicBooths,
      and(
        eq(publicBooths.sellerId, items.sellerId),
        or(ne(items.visibility, 'next_show'), publicBooths.isNext),
      ),
    )
    .innerJoin(shows, eq(shows.id, publicBooths.showId))
    .where(and(inArray(items.id, [...itemIds]), lte(publicBooths.startsAt, sql`now()`)));
}

/** How many people watch it, for an answer. Nothing as soon as it is switched off, and not only after the next count (D76). */
export const sayWatchers = (people: number | null) =>
  people === null || businessConfig.watchers.since === null ? {} : { watchers: people };

/** The page of one listing. The same answer for everything that is not public, whatever the reason. */
export async function loadListing(db: Reader, itemId: string) {
  const [found] = await readListings(db, [itemId]);
  if (found === undefined) throw new HttpError(404, 'not_found', 'There is no such listing');
  const { certNumber, ownerId, ...listed } = found;
  const rating = (await loadRatings(db, [ownerId], 'seller')).get(ownerId) ?? null;
  const hasCollection = await hasShownCollection(db, ownerId);
  return {
    ...listed,
    seller: { ...listed.seller, rating, hasCollection },
    slab: listed.slab && { ...listed.slab, certNumber },
  };
}

/**
 * All in one query. With two, an item that a seller changes in between would show the booths of before.
 * Never add a column here that is not public (AGENTS.md section 9), unless both functions above take it out.
 */
async function readListings(db: Reader, itemIds: readonly string[]) {
  if (itemIds.length === 0) return [];
  const rows = await db
    .select({
      id: items.id,
      visibility: sql<PublicVisibility>`${items.visibility}`,
      serial: items.serial,
      grader: items.grader,
      grade: items.grade,
      certNumber: items.certNumber,
      // Not even whether a teaser has a price.
      priceCents: sql<
        number | null
      >`case when ${items.visibility} <> 'teaser' then ${items.priceCents} end`,
      currency: items.currency,
      ships: sql<boolean>`${items.visibility} = 'live' and ${items.ships} and ${users.verificationLevel} >= ${SHIPS_FROM_LEVEL}`,
      isOnHold: isHeld,
      watchers: itemWatchers.people,
      seller: { handle: users.handle, displayName: users.displayName },
      ownerId: users.id,
      card: {
        id: cards.id,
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
        id: sealedProducts.id,
        upc: sealedProducts.upc,
        sport: sealedProducts.sport,
        brand: sealedProducts.brand,
        year: sealedProducts.year,
        name: sealedProducts.name,
        boxType: sealedProducts.boxType,
      },
      booth: {
        id: publicBooths.id,
        tableNumber: publicBooths.tableNumber,
        isConfirmed: publicBooths.isConfirmed,
      },
      show: boothShow,
    })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .leftJoin(cards, eq(cards.id, items.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, items.sealedProductId))
    .leftJoin(itemWatchers, eq(itemWatchers.itemId, items.id))
    .leftJoin(listing, eq(listing.itemId, items.id))
    .leftJoin(publicBooths, isAtBooth)
    .leftJoin(shows, eq(shows.id, publicBooths.showId))
    .where(
      and(
        // One parameter for all of them, so that the text is always the same.
        sql`${items.id} = any(${sql.param([...itemIds])}::uuid[])`,
        sql`app.is_listed(${items.visibility}, ${items.saleState})`,
        eq(users.status, 'active'),
      ),
    )
    .orderBy(asc(shows.startsAt), asc(shows.id))
    // The most frequent query of all, and planning it takes as long as running it. With a name each connection plans
    // it once.
    .prepare('listings')
    .execute();
  return itemIds.flatMap((itemId) => {
    const found = rows.filter((row) => row.id === itemId); // one for each booth
    if (found[0] === undefined) return [];
    const { grader, grade, priceCents, watchers, booth: _booth, show: _show, ...row } = found[0];
    return [
      {
        ...row,
        ...sayWatchers(watchers),
        slab: grader === null ? null : { grader, grade },
        price: { state: priceState(row.visibility, priceCents), cents: priceCents },
        booths: found.flatMap(({ booth, show }) => (booth && show ? [{ ...booth, show }] : [])),
      },
    ];
  });
}

function priceState(visibility: PublicVisibility, priceCents: number | null) {
  if (visibility === 'teaser') return 'coming_soon' as const;
  return priceCents === null ? ('ask' as const) : ('amount' as const);
}
