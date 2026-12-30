import { businessConfig } from '@app/config';
import {
  booths,
  createDatabase,
  type Database,
  follows,
  isCountedSince,
  itemPhotos,
  items,
  rememberMatches,
  sellerAccounts,
  type Transaction,
  users,
  wantItems,
  withTransaction,
} from '@app/db';
import { and, eq, inArray, not, sql } from 'drizzle-orm';

import { addFollow, removeFollow } from '../follows.ts';
import { idFor } from '../ids.ts';
import { setVisibility } from '../items.ts';
import { openSellerAccount } from '../sellers.ts';
import { addWant, removeWant } from '../wants.ts';
import type { Scene } from './filler.ts';
import { CROWD, type Neighbor, NEIGHBORS, type Stock, type Want, WANTED } from './neighbors.ts';
import { addExample, addPerson, findShop, lockExamples, takeBooth } from './shop.ts';
import { addPicture, storePictures } from './pictures.ts';
import { openShow, TEST_SHOW } from './show.ts';
import type { TestTools } from './world.ts';

// What the whole team shares (D80): the neighbors at the show, and the people who look for their cards. A tester can change
// none of it, so whatever is missing was never made. Each step finds that out by itself, and is one transaction or can begin
// anew, so it does not matter where the server stops.

/** A card of a neighbor, with whose it is. */
export interface Offered extends Stock {
  itemId: string;
  ownerId: string;
  sellerId: string;
}

/** All cards of the neighbors whose shops are there, by booth. */
async function findNeighbors(db: Pick<Database, 'select'>): Promise<Offered[]> {
  const { id, ownerUserId } = sellerAccounts;
  const ownerIds = NEIGHBORS.map((neighbor) => neighbor.id);
  const shops = await db
    .select({ id, ownerUserId })
    .from(sellerAccounts)
    .where(inArray(ownerUserId, ownerIds));
  return NEIGHBORS.flatMap(({ id: ownerId, stock }) => {
    const sellerId = shops.find((shop) => shop.ownerUserId === ownerId)?.id;
    if (sellerId === undefined) return [];
    return stock.map((one) => {
      return { ...one, ownerId, sellerId, itemId: idFor(sellerId, one.key) };
    });
  });
}

/** The neighbors of whom something is not there yet: their booth, a card or its photo. */
async function findMissing(db: Pick<Database, 'select'>, all: readonly Offered[]) {
  const atBooth = await db
    .select({ ownerId: sellerAccounts.ownerUserId })
    .from(booths)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, booths.sellerId))
    .where(and(eq(booths.showId, TEST_SHOW), eq(booths.status, 'confirmed')));
  const itemIds = all.map(({ itemId }) => itemId);
  const cards = await db
    .select({ id: items.id, photoId: itemPhotos.id })
    .from(items)
    .leftJoin(itemPhotos, eq(itemPhotos.itemId, items.id))
    .where(inArray(items.id, itemIds));
  const isThere = ({ itemId, picture }: Offered) =>
    cards.some(({ id, photoId }) => id === itemId && (photoId !== null || picture === undefined));
  return NEIGHBORS.filter(({ id, stock }) => {
    const theirs = all.filter((one) => one.ownerId === id && isThere(one));
    return theirs.length < stock.length || !atBooth.some(({ ownerId }) => ownerId === id);
  });
}

export const crowdIds = CROWD.map(({ id }) => id);
/** For the phones: the neighbors have the first numbers, and the crowd the next ones. */
const FIRST_OF_CROWD = NEIGHBORS.length + 1;

/**
 * Makes the shops with their cards, one after the other, and gives all cards that they have. Whoever looks meanwhile sees a
 * neighbor with a booth and all photos, or not yet: the first page would be full of cards without a photo, and it does not ask
 * again by itself.
 */
export async function addNeighbors(tools: TestTools, isOver: () => boolean): Promise<Offered[]> {
  const { pool, storage } = tools;
  const db = createDatabase(pool);
  const all = await findNeighbors(db);
  const missing = await findMissing(db, all);
  for (const neighbor of missing) {
    // Before the transactions, because nobody should wait for the storage.
    const photos = await storePictures(storage, neighbor.id, picturesOf(neighbor));
    if (isOver()) return [];
    // A short one of its own, because everybody who starts testing at this moment waits for the show.
    await withTransaction(pool, (tx) => openShop(tx, neighbor));
    await withTransaction(pool, (tx) => fillShop(tx, tools, neighbor, photos));
  }
  return missing.length === 0 ? all : findNeighbors(db);
}

const picturesOf = ({ stock }: Neighbor) =>
  stock.flatMap(({ key, picture }) => (picture === undefined ? [] : [{ key, picture }]));

// Two servers do both of these at the same moment during a deploy. Then the second one adds nothing.

async function openShop(tx: Transaction, neighbor: Neighbor): Promise<void> {
  const { id: userId, handle, displayName, booth } = neighbor;
  await lockExamples(tx, 'neighbors');
  const dates = await openShow(tx);
  if ((await findShop(tx, userId)) === undefined) {
    const number = NEIGHBORS.indexOf(neighbor) + 1;
    const email = `${handle}@example.com`;
    await addPerson(tx, { id: userId, handle, displayName, email, number });
    await openSellerAccount(tx, userId);
  }
  await takeBooth(tx, userId, dates, booth);
}

async function fillShop(
  tx: Transaction,
  { jobs, payments }: TestTools,
  { id: userId, stock }: Neighbor,
  photos: Awaited<ReturnType<typeof storePictures>>,
): Promise<void> {
  await lockExamples(tx, 'neighbors');
  const sellerId = await findShop(tx, userId);
  if (sellerId === undefined) throw new Error('The neighbor has no shop');
  const author = { sellerId, userId };
  const added: string[] = [];
  for (const { key, card, sealedProduct, slab, serial, priceCents } of stock) {
    const item = { card, sealedProduct, slab, serial, priceCents };
    const itemId = await addExample(tx, author, { ...item, clientId: key });
    const photo = photos.get(key);
    if (photo !== undefined) await addPicture(tx, itemId, photo);
    added.push(itemId);
  }
  const { refused } = await setVisibility(tx, { jobs, payments }, author, added, 'live');
  if (refused.length > 0) throw new Error(`A neighbor cannot sell: ${refused[0]?.reason}`);
}

/** The people who look for cards. They come before anybody who gets an offer of one of them. */
export async function addCrowd({ pool }: Scene): Promise<void> {
  const isOne = inArray(users.id, crowdIds);
  if ((await createDatabase(pool).$count(users, isOne)) >= CROWD.length) return;
  await withTransaction(pool, async (tx) => {
    await lockExamples(tx, 'crowd');
    const there = await tx.select({ id: users.id }).from(users).where(isOne);
    for (const [index, person] of CROWD.entries()) {
      if (there.some(({ id }) => id === person.id)) continue;
      const email = `${person.handle}@example.com`;
      await addPerson(tx, { ...person, email, number: FIRST_OF_CROWD + index });
    }
  });
}

/**
 * Whether what somebody adds now is counted: only from the day after the app has said so, and what was there before never is
 * (D76). So the crowd waits for that day too, or its cards and hearts would be for nothing.
 */
export async function isCounted({ pool }: Scene, since: string | null): Promise<boolean> {
  const { rows } = await createDatabase(pool).execute<{ yes: boolean }>(
    sql`select ${isCountedSince(sql`now()`, since)} as yes`,
  );
  return rows[0]?.yes === true;
}

/**
 * Puts cards of the neighbors on want lists. By the card that they have, whatever name it has got since. What somebody looks
 * for already stays as it is, with their price.
 *
 * What fits is there already, and is no news as in POST /wants: so call rememberMatches() for the ids that this gives back, in
 * another transaction. Not for all of a list, because what fits something else on it is news.
 */
export async function addToLists(
  tx: Transaction,
  offered: readonly Offered[],
  wants: readonly (Want & { userIds: readonly string[] })[],
): Promise<string[]> {
  const added: string[] = [];
  for (const { key, copy, maxPriceCents, userIds } of wants) {
    const { itemId = '', slab } = offered.find((one) => one.key === key) ?? {};
    const isThis = eq(items.id, itemId);
    const [item] = await tx.select({ cardId: items.cardId }).from(items).where(isThis);
    if (!item?.cardId) throw new Error(`No neighbor has the card ${key}`);
    const what = { cardId: item.cardId, copy, maxPriceCents, ...(copy === 'slab' && slab) };
    for (const userId of userIds) {
      const { wantId, isNew } = await addWant(tx, userId, what, { keepKnown: true });
      if (isNew) added.push(wantId);
    }
  }
  return added;
}

/** What the crowd looks for. Only people.count says how many they are, and it runs once more after this. */
export async function addWants(scene: Scene): Promise<void> {
  const { pool, jobs, neighbors } = scene;
  const { since } = businessConfig.wanted;
  if (!(await isCounted(scene, since))) return;
  const isOfCrowd = inArray(wantItems.userId, crowdIds);
  const counts = isCountedSince(wantItems.createdAt, since);
  const all = WANTED.reduce((sum, { people }) => sum + people, 0);
  const areThere = async (db: Pick<Database, '$count'>) =>
    (await db.$count(wantItems, and(isOfCrowd, counts))) >= all;
  if (await areThere(createDatabase(pool))) return;
  const added = await withTransaction(pool, async (tx) => {
    await lockExamples(tx, 'wants');
    if (await areThere(tx)) return [];
    // When the app has said something new since, those from before are never counted again. New ones take their place.
    const { id, userId } = wantItems;
    const old = await tx
      .select({ id, userId })
      .from(wantItems)
      .where(and(isOfCrowd, not(counts)));
    for (const want of old) await removeWant(tx, want.userId, want.id);
    const wants = WANTED.map((want) => ({ ...want, userIds: crowdIds.slice(0, want.people) }));
    await jobs.send(tx, 'people.count', {});
    return addToLists(tx, neighbors, wants);
  });
  if (added.length > 0)
    await withTransaction(pool, (tx) => rememberMatches(tx, inArray(wantItems.id, added)));
}

/** Hearts of the crowd that are counted, as far as the day goes. */
export const isHeartOfCrowd = () =>
  and(
    inArray(follows.userId, crowdIds),
    isCountedSince(follows.createdAt, businessConfig.watchers.since),
  );

/** The hearts of the crowd for some cards of the neighbors. */
export async function addWatchers(scene: Scene): Promise<void> {
  const { pool, neighbors } = scene;
  if (!(await isCounted(scene, businessConfig.watchers.since))) return;
  const watched = neighbors.filter(({ watchers }) => watchers !== undefined);
  const itemIds = watched.map(({ itemId }) => itemId);
  const all = watched.reduce((sum, { watchers = 0 }) => sum + watchers, 0);
  const isOne = and(isHeartOfCrowd(), inArray(follows.itemId, itemIds));
  if ((await createDatabase(pool).$count(follows, isOne)) >= all) return;
  await withTransaction(pool, async (tx) => {
    await lockExamples(tx, 'watchers'); // a heart that is there already stays the only one
    for (const { itemId, watchers = 0 } of watched) await addHearts(tx, itemId, watchers);
  });
}

/** So many of the crowd watch an item from now on. A heart that is too old to be counted makes room for a new one. */
export async function addHearts(tx: Transaction, itemId: string, people: number): Promise<void> {
  const { id, userId } = follows;
  const isOld = and(
    eq(follows.itemId, itemId),
    inArray(userId, crowdIds),
    not(isCountedSince(follows.createdAt, businessConfig.watchers.since)),
  );
  const old = await tx.select({ id, userId }).from(follows).where(isOld);
  for (const heart of old) await removeFollow(tx, heart.userId, heart.id);
  for (const person of crowdIds.slice(0, people)) {
    await addFollow(tx, { id: person, memberships: [] }, { itemId });
  }
}
