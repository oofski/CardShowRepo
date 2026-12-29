import {
  type Database,
  items,
  lockItems,
  sellerAccounts,
  type Transaction,
  USER_LOCK,
  users,
  writeAudit,
} from '@app/db';
import { ownedSellerId } from '@app/domain';
import { and, eq, isNotNull, sql } from 'drizzle-orm';

import type { LoadedAccount } from './accounts.ts';
import { isKept } from './collection-room.ts';
import { closeUnfitOffers } from './deals.ts';
import { HttpError } from './errors.ts';
import { addItem, lockSeller, noSuchItem } from './items.ts';
import type { ProductInput } from './products.ts';
import { addOwner } from './sellers.ts';

type Reader = Pick<Database, '$count'>;
type UserRow = typeof users.$inferSelect;

/** Where the collection of this person is: in their own shop, or in what only keeps it. */
export const collectionIdOf = (account: LoadedAccount): string | undefined =>
  ownedSellerId(account) ?? account.collector?.sellerId;

/** As their owner sees it. null = it has not begun. */
export async function viewOwn(
  db: Reader,
  sellerId: string | undefined,
  {
    collectionShownAt,
    collectionOffersOffAt,
  }: Pick<UserRow, 'collectionShownAt' | 'collectionOffersOffAt'>,
) {
  if (sellerId === undefined) return null;
  const count = await db.$count(items, isKept(sellerId));
  const takesOffers = collectionOffersOffAt === null;
  return { sellerId, isShown: collectionShownAt !== null, count, takesOffers };
}

/** What keeps the cards of somebody. It is no shop, so nobody finds it anywhere, until they open one. */
async function beginCollection(tx: Transaction, userId: string): Promise<string> {
  const isTheirs = eq(sellerAccounts.ownerUserId, userId);
  const [begun] = await tx
    .insert(sellerAccounts)
    .values({ ownerUserId: userId, isShop: false })
    .onConflictDoNothing({ target: sellerAccounts.ownerUserId })
    .returning({ id: sellerAccounts.id });
  if (begun === undefined) {
    // Another request of theirs was first.
    const [known] = await tx.select({ id: sellerAccounts.id }).from(sellerAccounts).where(isTheirs);
    if (known === undefined) throw new Error('The collection was not saved');
    return known.id;
  }
  await addOwner(tx, begun.id, userId);
  await writeAudit(tx, {
    actorId: userId,
    action: 'collection.begun',
    entity: 'seller_account',
    entityId: begun.id,
  });
  return begun.id;
}

/** Adds a card to the own collection, which begins with the first one. The same clientId again adds nothing. */
export async function addToCollection(
  tx: Transaction,
  account: LoadedAccount,
  input: ProductInput & { ships: boolean; clientId?: string | undefined },
): Promise<{ itemId: string; isNew: boolean }> {
  const { id: userId } = account;
  const sellerId = collectionIdOf(account) ?? (await beginCollection(tx, userId));
  return addItem(tx, { sellerId, userId }, { ...input, inCollection: true });
}

/** Changes of the whole collection wait for each other. The owner comes before their cards. */
async function lockOwner(tx: Transaction, { id }: LoadedAccount): Promise<UserRow> {
  const [user] = await tx.select().from(users).where(eq(users.id, id)).for(USER_LOCK);
  if (user === undefined) throw new Error('There is no such user');
  return user;
}

/**
 * Ends the open offers that the cards do not take any more, after a change of the whole collection. It locks all of them
 * and not only those with an offer: one that is being saved at this moment is not seen yet, but it has its card, so we
 * wait for it here. createOffer() looks once it has the card, so whoever comes after this is refused.
 */
async function endOffers(tx: Transaction, userId: string, sellerId: string): Promise<void> {
  await lockSeller(tx, sellerId); // so nobody puts one in meanwhile
  const cards = await lockItems(tx, isKept(sellerId));
  const itemIds = cards.map(({ id }) => id);
  await closeUnfitOffers(tx, userId, itemIds);
}

/** Shows the whole collection to everybody, or to nobody but its owner. The same again changes nothing. */
export async function setShown(
  tx: Transaction,
  account: LoadedAccount,
  isShown: boolean,
): Promise<UserRow> {
  const user = await lockOwner(tx, account);
  if (isShown === (user.collectionShownAt !== null)) return user;
  const sellerId = collectionIdOf(account);
  if (sellerId === undefined || (isShown && (await tx.$count(items, isKept(sellerId))) === 0)) {
    throw new HttpError(409, 'collection_empty', 'There is no card in your collection yet');
  }
  const [changed = user] = await tx
    .update(users)
    .set({ collectionShownAt: isShown ? sql`now()` : null })
    .where(eq(users.id, account.id))
    .returning();
  await writeAudit(tx, {
    actorId: account.id,
    action: isShown ? 'collection.shown' : 'collection.hidden',
    entity: 'seller_account',
    entityId: sellerId,
  });
  if (!isShown) await endOffers(tx, account.id, sellerId);
  return changed;
}

/** Whether people can make an offer for the cards that are only shown there. A hold goes on. The same again changes nothing. */
export async function setTakesOffers(
  tx: Transaction,
  account: LoadedAccount,
  isOn: boolean,
): Promise<UserRow> {
  const user = await lockOwner(tx, account);
  if (isOn === (user.collectionOffersOffAt === null)) return user;
  const [changed = user] = await tx
    .update(users)
    .set({ collectionOffersOffAt: isOn ? null : sql`now()` })
    .where(eq(users.id, account.id))
    .returning();
  await writeAudit(tx, {
    actorId: account.id,
    action: isOn ? 'collection.offers_on' : 'collection.offers_off',
    entity: 'user',
    entityId: account.id,
  });
  const sellerId = collectionIdOf(account);
  if (!isOn && sellerId !== undefined) await endOffers(tx, account.id, sellerId);
  return changed;
}

/**
 * The same for one card. Like a hold it is no new version of the card: a form that is open must not say that somebody
 * else has changed it.
 */
export async function setCardTakesOffers(
  tx: Transaction,
  account: LoadedAccount,
  itemId: string,
  isOn: boolean,
): Promise<void> {
  const sellerId = collectionIdOf(account);
  if (sellerId === undefined) throw noSuchItem();
  const isTheirs = and(eq(items.sellerId, sellerId), isNotNull(items.inCollectionSince));
  const [item] = await lockItems(tx, and(eq(items.id, itemId), isTheirs));
  if (item === undefined) throw noSuchItem();
  if (isOn === (item.collectionOffersOffAt === null)) return;
  await tx
    .update(items)
    .set({ collectionOffersOffAt: isOn ? null : sql`now()` })
    .where(eq(items.id, itemId));
  await writeAudit(tx, {
    actorId: account.id,
    action: isOn ? 'item.collection_offers_on' : 'item.collection_offers_off',
    entity: 'item',
    entityId: itemId,
  });
  if (!isOn) await closeUnfitOffers(tx, account.id, [itemId]);
}
