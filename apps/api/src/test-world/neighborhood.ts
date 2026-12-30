import { businessConfig } from '@app/config';
import {
  booths,
  createDatabase,
  type Database,
  follows,
  itemPhotos,
  items,
  rememberMatches,
  sellerAccounts,
  type Transaction,
  users,
  wantItems,
  withTransaction,
} from '@app/db';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { addFollow } from '../follows.ts';
import { idFor } from '../ids.ts';
import { setVisibility } from '../items.ts';
import { openSellerAccount } from '../sellers.ts';
import { addWant } from '../wants.ts';
import type { Scene } from './filler.ts';
import { CROWD, NEIGHBORS, type Stock, type Want, WANTED } from './neighbors.ts';
import {
  addExample,
  addPerson,
  addPicture,
  lockExamples,
  storePicture,
  takeBooth,
} from './shop.ts';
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

export const crowdIds = CROWD.map(({ id }) => id);
/** For the phones: the neighbors have the first numbers, and the crowd the next ones. */
const FIRST_OF_CROWD = NEIGHBORS.length + 1;

/** Makes the shops with their cards, each at a booth, and gives all cards that they have. */
export async function addNeighbors(tools: TestTools, isOver: () => boolean): Promise<Offered[]> {
  const { pool, jobs, payments } = tools;
  const db = createDatabase(pool);
  const all = await findNeighbors(db);
  const itemIds = all.map(({ itemId }) => itemId);
  const there = new Set(
    (await db.select({ id: items.id }).from(items).where(inArray(items.id, itemIds))).map(
      ({ id }) => id,
    ),
  );
  const missing = NEIGHBORS.filter(({ id, stock }) => {
    const theirs = all.filter(({ ownerId, itemId }) => ownerId === id && there.has(itemId));
    return theirs.length < stock.length;
  });
  for (const { id: userId, handle, displayName, stock } of missing) {
    if (isOver()) return [];
    await withTransaction(pool, async (tx) => {
      // Two servers do this at the same moment during a deploy. Then the second one adds nothing.
      await lockExamples(tx, 'neighbors');
      const isThis = eq(sellerAccounts.ownerUserId, userId);
      let [shop] = await tx.select().from(sellerAccounts).where(isThis);
      if (shop === undefined) {
        const number = NEIGHBORS.findIndex(({ id }) => id === userId) + 1;
        const email = `${handle}@example.com`;
        await addPerson(tx, { id: userId, handle, displayName, email, number });
        shop = await openSellerAccount(tx, userId);
      }
      const author = { sellerId: shop.id, userId };
      const added: string[] = [];
      for (const { key, card, sealedProduct, slab, serial, priceCents } of stock) {
        const item = { card, sealedProduct, slab, serial, priceCents };
        added.push(await addExample(tx, author, { ...item, clientId: key }));
      }
      const { refused } = await setVisibility(tx, { jobs, payments }, author, added, 'live');
      if (refused.length > 0) throw new Error(`A neighbor cannot sell: ${refused[0]?.reason}`);
    });
  }
  await openBooths(tools);
  return missing.length === 0 ? all : findNeighbors(db);
}

async function openBooths({ pool }: Pick<TestTools, 'pool'>): Promise<void> {
  const confirmed = await createDatabase(pool)
    .select({ ownerId: sellerAccounts.ownerUserId })
    .from(booths)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, booths.sellerId))
    .where(and(eq(booths.showId, TEST_SHOW), eq(booths.status, 'confirmed')));
  const missing = NEIGHBORS.filter(({ id }) => !confirmed.some(({ ownerId }) => ownerId === id));
  if (missing.length === 0) return;
  // A short one, because everybody who starts testing at this moment waits for the show.
  await withTransaction(pool, async (tx) => {
    const dates = await openShow(tx);
    for (const { id, booth } of missing) await takeBooth(tx, id, dates, booth);
  });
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
  if (since === null) return false;
  const { rows } = await createDatabase(pool).execute<{ yes: boolean }>(
    sql`select (now() at time zone 'UTC')::date > ${since}::date as yes`,
  );
  return rows[0]?.yes === true;
}

/** Puts cards of the neighbors on want lists. By the card that they have, whatever name it has got since. */
export async function addToLists(
  tx: Transaction,
  offered: readonly Offered[],
  wants: readonly (Want & { userIds: readonly string[] })[],
): Promise<void> {
  for (const { key, copy, maxPriceCents, userIds } of wants) {
    const { itemId = '', slab } = offered.find((one) => one.key === key) ?? {};
    const isThis = eq(items.id, itemId);
    const [item] = await tx.select({ cardId: items.cardId }).from(items).where(isThis);
    if (!item?.cardId) throw new Error(`No neighbor has the card ${key}`);
    const what = { cardId: item.cardId, copy, maxPriceCents, ...(copy === 'slab' && slab) };
    for (const userId of userIds) await addWant(tx, userId, what);
  }
}

/** What the crowd looks for. Only people.count says how many they are, and it runs once more after this. */
export async function addWants(scene: Scene): Promise<void> {
  const { pool, jobs, neighbors } = scene;
  if (!(await isCounted(scene, businessConfig.wanted.since))) return;
  const isOfCrowd = inArray(wantItems.userId, crowdIds);
  const all = WANTED.reduce((sum, { people }) => sum + people, 0);
  const areThere = async (db: Pick<Database, '$count'>) =>
    (await db.$count(wantItems, isOfCrowd)) >= all;
  if (await areThere(createDatabase(pool))) return;
  const isNew = await withTransaction(pool, async (tx) => {
    await lockExamples(tx, 'wants');
    if (await areThere(tx)) return false;
    const wants = WANTED.map((want) => ({ ...want, userIds: crowdIds.slice(0, want.people) }));
    await addToLists(tx, neighbors, wants);
    await jobs.send(tx, 'people.count', {});
    return true;
  });
  // What they can buy already is no news for them, as in POST /wants.
  if (isNew) await withTransaction(pool, (tx) => rememberMatches(tx, isOfCrowd));
}

/** The hearts of the crowd for some cards of the neighbors. */
export async function addWatchers(scene: Scene): Promise<void> {
  const { pool, neighbors } = scene;
  if (!(await isCounted(scene, businessConfig.watchers.since))) return;
  const watched = neighbors.filter(({ watchers }) => watchers !== undefined);
  const itemIds = watched.map(({ itemId }) => itemId);
  const all = watched.reduce((sum, { watchers = 0 }) => sum + watchers, 0);
  const isOfCrowd = and(inArray(follows.userId, crowdIds), inArray(follows.itemId, itemIds));
  if ((await createDatabase(pool).$count(follows, isOfCrowd)) >= all) return;
  await withTransaction(pool, async (tx) => {
    await lockExamples(tx, 'watchers'); // a heart that is there already stays the only one
    for (const { itemId, watchers = 0 } of watched) await addHearts(tx, itemId, watchers);
  });
}

/** So many of the crowd watch an item from now on. */
export async function addHearts(tx: Transaction, itemId: string, people: number): Promise<void> {
  for (const id of crowdIds.slice(0, people)) {
    await addFollow(tx, { id, memberships: [] }, { itemId });
  }
}

const PICTURES_AT_ONCE = 2;

/** Last, because each is two requests to the storage. Until then a card of a neighbor has no picture. */
export async function addPictures({ pool, storage, neighbors, isOver }: Scene): Promise<void> {
  const db = createDatabase(pool);
  const shown = neighbors.flatMap(({ itemId, picture }) =>
    picture === undefined ? [] : [{ itemId, picture, id: idFor(itemId, picture) }],
  );
  const { id: photoId } = itemPhotos;
  const isOne = inArray(
    photoId,
    shown.map(({ id }) => id),
  );
  const there = await db.select({ id: photoId }).from(itemPhotos).where(isOne);
  const missing = shown.filter(({ id }) => !there.some((photo) => photo.id === id));
  for (let start = 0; start < missing.length && !isOver(); start += PICTURES_AT_ONCE) {
    await Promise.all(
      missing.slice(start, start + PICTURES_AT_ONCE).map(async ({ itemId, id, picture }) => {
        await addPicture(db, itemId, await storePicture(storage, id, picture));
      }),
    );
  }
}
