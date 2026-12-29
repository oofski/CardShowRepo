import { businessConfig } from '@app/config';
import {
  type Database,
  follows,
  items,
  listings,
  sellerAccounts,
  shows,
  type Transaction,
  USER_LOCK,
  users,
} from '@app/db';
import { and, desc, eq, isNotNull, isNull, not, or, type SQL, sql } from 'drizzle-orm';

import type { LoadedAccount } from './accounts.ts';
import { buyers, hasBlocked, owners } from './contacts.ts';
import type { ViewDependencies } from './deal-views.ts';
import { loadTitle } from './deals.ts';
import { HttpError } from './errors.ts';
import { loadTiles } from './listings.ts';
import { findPublicItem, noSuchListing } from './messages.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';
import { loadShow, publicShow, withLocalDays } from './shows.ts';

type Reader = Pick<Database, 'select' | '$count'>;
type Account = Pick<LoadedAccount, 'id' | 'memberships'>;

/** Exactly one of the three. */
export interface Target {
  itemId?: string | undefined;
  sellerHandle?: string | undefined;
  showId?: string | undefined;
}

type What = Pick<
  typeof follows.$inferInsert,
  | 'itemId'
  | 'itemTitle'
  | 'itemSellerId'
  | 'lowPriceCents'
  | 'knownAsTeaser'
  | 'sellerId'
  | 'showId'
>;

/** Follows an item, a seller or a show. The same one again changes nothing. */
export async function addFollow(
  tx: Transaction,
  account: Account,
  target: Target,
): Promise<{ followId: string; isNew: boolean }> {
  // One after the other, so that the same request at the same moment finds this one, and the limit holds.
  await tx.select({ id: users.id }).from(users).where(eq(users.id, account.id)).for(USER_LOCK);
  const what = await readTarget(tx, account, target);
  const isTheirs = eq(follows.userId, account.id);
  const { itemId, sellerId, showId } = what;
  const [known] = await tx
    .select({ id: follows.id })
    .from(follows)
    .where(
      and(
        isTheirs,
        or(
          itemId ? eq(follows.itemId, itemId) : undefined,
          sellerId ? eq(follows.sellerId, sellerId) : undefined,
          showId ? eq(follows.showId, showId) : undefined,
        ),
      ),
    );
  if (known !== undefined) return { followId: known.id, isNew: false };
  if ((await tx.$count(follows, isTheirs)) >= businessConfig.follows.perPerson) {
    throw new HttpError(409, 'too_many_follows', 'You follow too many things');
  }
  const [added] = await tx
    .insert(follows)
    .values({ userId: account.id, ...what, toldUntil: sellerId ? sql`now()` : null })
    .returning({ id: follows.id });
  if (added === undefined) throw new Error('The follow was not saved');
  return { followId: added.id, isNew: true };
}

async function readTarget(tx: Transaction, account: Account, target: Target): Promise<What> {
  const refuseOwn = (sellerId: string) => {
    if (account.memberships.some((one) => one.sellerId === sellerId)) {
      throw new HttpError(409, 'own_item', 'This is your own');
    }
  };
  const { itemId, sellerHandle, showId } = target;
  if (itemId !== undefined) {
    // Before anything takes a lock on it, so that a private item answers as fast as one that does not exist.
    if ((await findPublicItem(tx, itemId)) === undefined) throw noSuchListing();
    // Whoever changes the price waits for this, or was first. Otherwise a price that falls at this moment would be
    // neither the one that they know nor news.
    await tx.select({ id: items.id }).from(items).where(eq(items.id, itemId)).for('key share');
    const item = await findPublicItem(tx, itemId);
    if (item === undefined) throw noSuchListing();
    refuseOwn(item.sellerId);
    const [listed] = await tx.select().from(listings).where(eq(listings.itemId, itemId));
    const itemTitle = await loadTitle(tx, itemId);
    if (listed === undefined || itemTitle === undefined) throw noSuchListing();
    const { sellerId: itemSellerId, visibility } = item;
    const { priceCents: lowPriceCents } = listed;
    const knownAsTeaser = visibility === 'teaser';
    return { itemId, itemTitle, itemSellerId, lowPriceCents, knownAsTeaser };
  }
  if (sellerHandle !== undefined) {
    const [seller] = await tx
      .select({ id: sellerAccounts.id })
      .from(sellerAccounts)
      .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
      .where(
        and(
          eq(users.handle, sellerHandle),
          eq(users.status, 'active'),
          eq(sellerAccounts.isShop, true),
        ),
      );
    if (seller === undefined) throw new HttpError(404, 'not_found', 'There is no such seller');
    refuseOwn(seller.id);
    return { sellerId: seller.id };
  }
  if (showId === undefined) throw new Error('The follow is about nothing');
  await loadShow(tx, showId); // 404 for a show that does not exist
  return { showId };
}

/** The same for one of someone else and one that does not exist. */
export async function removeFollow(
  db: Pick<Database, 'delete'>,
  userId: string,
  followId: string,
): Promise<void> {
  const removed = await db
    .delete(follows)
    .where(and(eq(follows.id, followId), eq(follows.userId, userId)))
    .returning({ id: follows.id });
  if (removed.length === 0) {
    throw new HttpError(404, 'not_found', 'You do not follow this');
  }
}

/** What each follow is about, by the names that everyone uses. A suspended seller is missing, as everywhere. */
export async function listFollowed(db: Reader, userId: string, which?: SQL) {
  return db
    .select({
      id: follows.id,
      itemId: follows.itemId,
      sellerHandle: owners.handle,
      showId: follows.showId,
    })
    .from(follows)
    .leftJoin(sellerAccounts, eq(sellerAccounts.id, follows.sellerId))
    .leftJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .where(
      and(
        eq(follows.userId, userId),
        or(isNull(follows.sellerId), eq(owners.status, 'active')),
        which,
      ),
    )
    .orderBy(desc(follows.createdAt), desc(follows.id));
}

export async function loadFollowed(db: Reader, userId: string, followId: string) {
  const [followed] = await listFollowed(db, userId, eq(follows.id, followId));
  if (followed === undefined) throw new HttpError(404, 'not_found', 'You do not follow this');
  return followed;
}

export const FOLLOWED = ['items', 'sellers', 'shows'] as const;
type Followed = (typeof FOLLOWED)[number];

/** A suspended seller is missing. Their items stay, as items that nobody can see any more. */
const isKind: Record<Followed, SQL | undefined> = {
  items: isNotNull(follows.itemId),
  sellers: and(isNotNull(follows.sellerId), eq(owners.status, 'active')),
  shows: isNotNull(follows.showId),
};

/** A page of one kind, the newest first. Nothing of a seller whom they have blocked. */
export async function listFollows(
  view: ViewDependencies & { db: Reader },
  userId: string,
  { what, after, limit }: Page & { what: Followed },
) {
  const { db } = view;
  const { id, createdAt } = follows;
  const found = await db
    .select({
      id,
      since: createdAt,
      microseconds: microsecondsOf(createdAt),
      itemId: follows.itemId,
      itemTitle: follows.itemTitle,
      seller: { handle: owners.handle, displayName: owners.displayName },
      show: publicShow,
    })
    .from(follows)
    .innerJoin(buyers, eq(buyers.id, follows.userId))
    .leftJoin(
      sellerAccounts,
      sql`${sellerAccounts.id} = coalesce(${follows.sellerId}, ${follows.itemSellerId})`,
    )
    .leftJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .leftJoin(shows, eq(shows.id, follows.showId))
    .where(
      and(
        eq(follows.userId, userId),
        isKind[what],
        or(isNull(owners.id), not(hasBlocked(buyers.id, owners.id))),
        comesAfter(createdAt, id, after),
      ),
    )
    .orderBy(desc(createdAt), desc(id))
    .limit(limit + 1);
  const { rows, next } = cutPage(found, limit, (follow) => follow);
  const tiles = await loadTiles(
    view,
    rows.flatMap(({ itemId }) => itemId ?? []),
  );
  return {
    follows: rows.map(({ itemId, seller, show, ...follow }) => ({
      id: follow.id,
      since: follow.since,
      itemTitle: follow.itemTitle,
      listing: tiles.find((tile) => tile.id === itemId) ?? null,
      seller: what === 'sellers' ? seller : null,
      show: show === null ? null : withLocalDays(show),
    })),
    next,
  };
}
