import {
  cards,
  type Database,
  items,
  listings,
  publicBooths,
  sealedProducts,
  sellerAccounts,
  shows,
  users,
} from '@app/db';
import type { Visibility } from '@app/domain';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { HttpError } from './errors.ts';

type Reader = Pick<Database, 'select'>;

/** Nothing private is ever listed: see app.is_listed() in the migration. */
type PublicVisibility = Exclude<Visibility, 'private'>;

/** From this level on a seller can sell online (TRUST-2). */
export const SHIPS_FROM_LEVEL = 2;

export const listing = alias(listings, 'listing');

/**
 * What is at a public booth: everything that its seller has published, but what is kept for the next show
 * only at the next show. Every list and every count of the items of a booth uses this.
 */
export const isAtBooth = sql`${publicBooths.sellerId} = ${listing.sellerId}
  and (${publicBooths.isNext} or not ${listing.words} @@ '''=next_show''')`;

/**
 * What everyone may see of these items, in the same order. It reads the real tables and not what the search
 * found, so an item that was taken down a moment ago is missing. Never add a column here that is not public
 * (AGENTS.md section 9).
 */
export async function loadListings(db: Reader, itemIds: readonly string[]) {
  if (itemIds.length === 0) return [];
  const booths = await loadBooths(db, itemIds);
  const rows = await db
    .select({
      id: items.id,
      visibility: sql<PublicVisibility>`${items.visibility}`,
      serial: items.serial,
      grader: items.grader,
      grade: items.grade,
      // Not even whether a teaser has a price.
      priceCents: sql<
        number | null
      >`case when ${items.visibility} <> 'teaser' then ${items.priceCents} end`,
      currency: items.currency,
      ships: sql<boolean>`${items.visibility} = 'live' and ${items.ships} and ${users.verificationLevel} >= ${SHIPS_FROM_LEVEL}`,
      isOnHold: sql<boolean>`${items.saleState} = 'reserved'`,
      seller: { handle: users.handle, displayName: users.displayName },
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
    })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .leftJoin(cards, eq(cards.id, items.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, items.sealedProductId))
    .where(
      and(
        inArray(items.id, [...itemIds]),
        sql`app.is_listed(${items.visibility}, ${items.saleState})`,
        eq(users.status, 'active'),
      ),
    );
  return itemIds
    .flatMap((itemId) => rows.find((row) => row.id === itemId) ?? [])
    .map(({ grader, grade, priceCents, ...row }) => ({
      ...row,
      slab: grader === null ? null : { grader, grade },
      price: { state: priceState(row.visibility, priceCents), cents: priceCents },
      booths: booths.filter((one) => one.itemId === row.id),
    }));
}

function priceState(visibility: PublicVisibility, priceCents: number | null) {
  if (visibility === 'teaser') return 'coming_soon' as const;
  return priceCents === null ? ('ask' as const) : ('amount' as const);
}

/** Where these items are or will be, the next show first. */
function loadBooths(db: Reader, itemIds: readonly string[]) {
  return db
    .select({
      itemId: listing.itemId,
      id: publicBooths.id,
      tableNumber: publicBooths.tableNumber,
      isConfirmed: publicBooths.isConfirmed,
      show: {
        id: shows.id,
        name: shows.name,
        startsAt: shows.startsAt,
        endsAt: shows.endsAt,
        timeZone: shows.timeZone,
      },
    })
    .from(listing)
    .innerJoin(publicBooths, isAtBooth)
    .innerJoin(shows, eq(shows.id, publicBooths.showId))
    .where(inArray(listing.itemId, [...itemIds]))
    .orderBy(asc(shows.startsAt), asc(shows.id));
}

/** The page of one listing. The same answer for everything that is not public, whatever the reason. */
export async function loadListing(db: Reader, itemId: string) {
  const [found] = await loadListings(db, [itemId]);
  if (found === undefined) throw new HttpError(404, 'not_found', 'There is no such listing');
  // Only here, so that no list hands out thousands of real numbers for fakes.
  const [item] = await db
    .select({ certNumber: items.certNumber })
    .from(items)
    .where(eq(items.id, itemId));
  return { ...found, slab: found.slab && { ...found.slab, certNumber: item?.certNumber ?? null } };
}
