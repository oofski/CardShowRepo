import { businessConfig } from '@app/config';
import { type Database, follows, items, saleStateNow, threads, wantItems } from '@app/db';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { LoadedAccount } from './accounts.ts';
import { loadOffers, type ViewDependencies } from './deal-views.ts';
import { listing, loadTiles } from './listings.ts';
import { isPartOfThread, readThreads } from './messages.ts';
import { findUnread } from './notifications.ts';
import { findHoldsOf, findWaiting } from './offers.ts';
import { collectionIdOf } from './own-collection.ts';
import { countWaitingFor, isTurnOf, listSales, viewSales } from './sales.ts';
import { loadShowsNow } from './shows.ts';
import { findWantedAt, loadTables, type Tables, walkAlong } from './wants.ts';

type Reader = Pick<Database, 'select' | 'execute' | '$count'>;
type Views = ViewDependencies & { db: Reader };

/**
 * What waits for somebody: the first page of the app and the number in its menu (D76). As a buyer and for their own
 * collection, and of their shops only how much. Each part comes from the code of the page that it leads to, so nobody sees
 * more here than there.
 */
export async function loadWaiting(views: Views, account: LoadedAccount) {
  const { db } = views;
  const { home } = businessConfig;
  const collectionId = collectionIdOf(account);
  const { yours, theirs, inShop } = await findWaiting(db, account, collectionId, home);
  const loaded = await loadOffers(views, account, [...yours.offerIds, ...theirs.offerIds]);
  // One can have ended by the clock since the question before.
  const waits = loaded.filter(
    ({ isYourTurn, hold }) => isYourTurn || (hold !== null && hold.isActive),
  );
  const open = loaded.filter(({ status, isYourTurn }) => status === 'open' && !isYourTurn);
  const ended = yours.offerIds.length - waits.length;

  const waitingSales = await countWaitingFor(db, account, 'buyer');
  const purchases = waitingSales === 0 ? [] : await loadPurchases(views, account.id);

  const unread = Object.groupBy(await findUnread(db, account, collectionId), ({ inShop: isShop }) =>
    isShop ? 'shop' : 'yours',
  );
  const talks = unread.yours ?? [];
  const conversations = await loadUnread(db, account, talks.slice(0, home.threads));

  return {
    count: yours.count - ended + waitingSales + talks.length,
    offers: waits,
    sales: purchases,
    threads: conversations,
    theirs: { count: theirs.count - (theirs.offerIds.length - open.length), offers: open },
    inShop:
      inShop +
      (account.memberships.length === 0 ? 0 : await countWaitingFor(db, account, 'seller')) +
      (unread.shop?.length ?? 0),
    shows: await loadShowsNow(db),
  };
}

/** Those where nothing goes on before the buyer has done something. */
async function loadPurchases(views: Views, userId: string) {
  const isTheirTurn = isTurnOf(userId, 'buyer');
  const limit = businessConfig.home.sales;
  const { rows } = await listSales(views.db, isTheirTurn, { limit }, sql<boolean>`true`);
  return viewSales(views, 'buyer', rows);
}

async function loadUnread(
  db: Reader,
  account: LoadedAccount,
  unread: readonly { threadId: string; count: number }[],
) {
  if (unread.length === 0) return [];
  const countOf = new Map(unread.map(({ threadId, count }) => [threadId, count]));
  const which = and(inArray(threads.id, [...countOf.keys()]), isPartOfThread(account));
  const found = await readThreads(db, account, { which }, unread.length);
  return found.map(({ view }) => ({ ...view, unread: countOf.get(view.id) ?? 0 }));
}

/**
 * The own list for a walk through a show: what somebody follows or looks for and can buy there now, each item once and by
 * booth, and what is on hold for them there. Nothing of a seller whom they have blocked or work for.
 */
export async function loadWalk(views: Views, account: LoadedAccount, showId: string) {
  const { db } = views;
  const tables = await loadTables(db, account.id, showId);
  // At the same time, because none of them needs another one and the lists can be long.
  const [wanted, watched, holds] = await Promise.all([
    findWantedAt(db, eq(wantItems.userId, account.id), tables),
    findWatchedAt(db, account.id, tables),
    findHoldsOf(db, account.id).then((offerIds) => loadOffers(views, account, offerIds)),
  ]);
  const followOf = new Map(watched.map(({ id, followId }) => [id, followId]));
  // The wanted ones are cut already. What comes after that is after all of these too.
  const known = new Set(wanted.map(({ id }) => id));
  const onlyWatched = watched
    .filter(({ id }) => !known.has(id))
    .map((item) => ({ ...item, wantIds: [], maxPriceCents: null }));
  const walk = walkAlong([...wanted, ...onlyWatched]);
  const tiles = await loadTiles(
    views,
    walk.map(({ id }) => id),
  );
  const tileOf = new Map(tiles.map((tile) => [tile.id, tile]));
  return {
    cards: walk.flatMap(({ id, wantIds, maxPriceCents }) => {
      const tile = tileOf.get(id);
      return tile === undefined
        ? []
        : { followId: followOf.get(id) ?? null, wantIds, maxPriceCents, listing: tile };
    }),
    holds: holds.filter(({ booth }) => booth?.show.id === showId),
  };
}

/** What somebody follows there and can have now. */
function findWatchedAt(db: Reader, userId: string, { isOfOne, isThere, placeOf }: Tables) {
  const isTheirs = eq(follows.userId, userId);
  const itemIds = db.select({ id: follows.itemId }).from(follows).where(isTheirs);
  return db
    .select({ id: items.id, followId: follows.id, place: placeOf(listing.sellerId) })
    .from(items)
    .innerJoin(listing, eq(listing.itemId, items.id))
    .innerJoin(follows, and(isTheirs, eq(follows.itemId, items.id)))
    .where(
      and(
        // As a list, see findWantedAt().
        sql`${items.id} = any(array(${itemIds}))`,
        isOfOne(items.sellerId),
        isThere,
        eq(saleStateNow, 'available'),
      ),
    );
}
