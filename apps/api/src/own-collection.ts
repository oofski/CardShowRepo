import {
  type Database,
  items,
  sellerAccounts,
  type Transaction,
  USER_LOCK,
  users,
  writeAudit,
} from '@app/db';
import { ownedSellerId } from '@app/domain';
import { eq, sql } from 'drizzle-orm';

import type { LoadedAccount } from './accounts.ts';
import { isKept } from './collection-room.ts';
import { HttpError } from './errors.ts';
import { addItem } from './items.ts';
import type { ProductInput } from './products.ts';
import { addOwner } from './sellers.ts';

type Reader = Pick<Database, '$count'>;

/** Where the collection of this person is: in their own shop, or in what only keeps it. */
export const collectionIdOf = (account: LoadedAccount): string | undefined =>
  ownedSellerId(account) ?? account.collector?.sellerId;

/** As their owner sees it. null = it has not begun. */
export async function viewOwn(
  db: Reader,
  sellerId: string | undefined,
  { collectionShownAt }: Pick<typeof users.$inferSelect, 'collectionShownAt'>,
) {
  if (sellerId === undefined) return null;
  const isShown = collectionShownAt !== null;
  return { sellerId, isShown, count: await db.$count(items, isKept(sellerId)) };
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

/** Shows the whole collection to everybody, or to nobody but its owner. The same again changes nothing. */
export async function setShown(
  tx: Transaction,
  account: LoadedAccount,
  isShown: boolean,
): Promise<typeof users.$inferSelect> {
  const isThis = eq(users.id, account.id);
  const [user] = await tx.select().from(users).where(isThis).for(USER_LOCK);
  if (user === undefined) throw new Error('There is no such user');
  if (isShown === (user.collectionShownAt !== null)) return user;
  const sellerId = collectionIdOf(account);
  if (sellerId === undefined || (isShown && (await tx.$count(items, isKept(sellerId))) === 0)) {
    throw new HttpError(409, 'collection_empty', 'There is no card in your collection yet');
  }
  const [changed = user] = await tx
    .update(users)
    .set({ collectionShownAt: isShown ? sql`now()` : null })
    .where(isThis)
    .returning();
  await writeAudit(tx, {
    actorId: account.id,
    action: isShown ? 'collection.shown' : 'collection.hidden',
    entity: 'seller_account',
    entityId: sellerId,
  });
  return changed;
}
