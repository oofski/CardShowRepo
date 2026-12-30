import {
  createDatabase,
  type Database,
  items,
  sellerAccounts,
  type Transaction,
  users,
  withTransaction,
} from '@app/db';
import { updatePlan } from '@app/payments';
import type { PhotoStorage } from '@app/providers';
import { eq, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import { idFor } from '../ids.ts';
import { setVisibility } from '../items.ts';
import { openSellerAccount } from '../sellers.ts';
import { EXAMPLES } from './examples.ts';
import { givePair, type TestPair } from './pair.ts';
import {
  addExample,
  addPerson,
  addPicture,
  lockExamples,
  storePicture,
  takeBooth,
} from './shop.ts';
import { openShow } from './show.ts';
import { type TestWorld, worldProblem } from './world.ts';

type Admin = Pick<typeof users.$inferSelect, 'id' | 'displayName' | 'termsAgreed'>;

/** Each picture is two uploads, and each upload is a request of its own. */
const PICTURES_AT_ONCE = 2;

/**
 * Makes what is missing for an admin who wants to test (D73), and gives their two test people. Each step finds out by
 * itself whether it is done. So after a break the next try goes on, and never makes a second pair.
 *
 * What is around the two, such as neighbors and offers (D80), can still come after the answer: see createFiller().
 *
 * @param pool of the real world, where only the ids of the two are.
 */
export async function startTesting(pool: Pool, world: TestWorld, admin: Admin) {
  const pair = await givePair(pool, admin.id);
  try {
    const people = await openShop(world, pair, admin);
    await world.filler.fill(pair);
    return people;
  } catch (error) {
    throw worldProblem(error);
  }
}

async function openShop(world: TestWorld, pair: TestPair, admin: Admin) {
  const db = createDatabase(world.pool);
  const dates = await withTransaction(world.pool, openShow);
  const photos = (await areThere(db, pair))
    ? undefined
    : await storePictures(world.storage, pair.sellerId);
  await withTransaction(world.pool, async (tx) => {
    await lockExamples(tx, `shop of ${pair.sellerId}`);
    // Or another phone has made them at the same moment.
    if (photos !== undefined && !(await areThere(tx, pair))) {
      await makePeople(tx, pair, admin);
      await fillShop(tx, world, pair.sellerId, { photos, dates });
    } else await takeBooth(tx, pair.sellerId, dates, boothOf(pair.sellerId));
  });
  return { buyer: await loadPerson(db, pair.buyerId), seller: await loadPerson(db, pair.sellerId) };
}

/** Both of them, or neither: they come in one transaction. */
const areThere = async (db: Pick<Database, '$count'>, { buyerId, sellerId }: TestPair) =>
  (await db.$count(users, inArray(users.id, [buyerId, sellerId]))) === 2;

async function loadPerson(db: Pick<Database, 'select'>, userId: string) {
  const { id, handle, displayName, email } = users;
  const [person] = await db
    .select({ id, handle, displayName, email: sql<string>`coalesce(${email}, '')` })
    .from(users)
    .where(eq(id, userId));
  if (person === undefined) throw new Error('The test person was not saved');
  return person;
}

type Photo = Awaited<ReturnType<typeof storePicture>>;

/** Puts the pictures of a shop into the storage. With the same names each time, so a second try leaves none over. */
async function storePictures(storage: PhotoStorage, ownerId: string): Promise<Map<string, Photo>> {
  const photos = new Map<string, Photo>();
  for (let start = 0; start < EXAMPLES.length; start += PICTURES_AT_ONCE) {
    await Promise.all(
      EXAMPLES.slice(start, start + PICTURES_AT_ONCE).map(async ({ picture }) => {
        photos.set(picture, await storePicture(storage, idFor(ownerId, picture), picture));
      }),
    );
  }
  return photos;
}

/** The longest first name that we take over. Nobody has checked how long the name of the admin is without a space. */
const NAME_LENGTH = 30;

async function makePeople(tx: Transaction, pair: TestPair, admin: Admin): Promise<void> {
  // Colleagues see the shops of each other.
  const [first = ''] = admin.displayName.trim().split(/\s+/);
  const name = Array.from(first).slice(0, NAME_LENGTH).join('');
  for (const [id, kind, handle] of [
    [pair.buyerId, 'Buyer', 'buyer'],
    [pair.sellerId, 'Shop', 'seller'],
  ] as const) {
    const code = id.slice(0, 6);
    await addPerson(tx, {
      id,
      handle: `test_${kind.toLowerCase()}_${code}`,
      displayName: `${name}'s Test ${kind}`,
      email: `${handle}-${code}@example.com`,
      number: parseInt(code, 16),
      termsAgreed: admin.termsAgreed ?? undefined,
    });
  }
}

/** Three digits, and the neighbors have fewer. */
const boothOf = (userId: string) => String(100 + (parseInt(userId.slice(0, 6), 16) % 900));

async function fillShop(
  tx: Transaction,
  { jobs, payments }: TestWorld,
  userId: string,
  { photos, dates }: { photos: ReadonlyMap<string, Photo>; dates: string[] },
): Promise<void> {
  const { id: sellerId } = await openSellerAccount(tx, userId);
  // The plan with everything in it. In the real world an admin gives it, and here is none.
  const isThis = eq(sellerAccounts.id, sellerId);
  await tx.update(sellerAccounts).set({ grantedPlan: 'team' }).where(isThis);
  await updatePlan(tx, sellerId, null);

  await takeBooth(tx, userId, dates, boothOf(userId));

  const author = { sellerId, userId };
  for (const [index, { picture, visibility, ...item }] of EXAMPLES.entries()) {
    const itemId = await addExample(tx, author, item);
    // One after the other, or they would all be of the same moment and in no order.
    const createdAt = sql`now() - make_interval(secs => ${index})`;
    await tx.update(items).set({ createdAt }).where(eq(items.id, itemId));
    const photo = photos.get(picture);
    if (photo === undefined) throw new Error('An example has no picture');
    await addPicture(tx, itemId, photo);
    if (visibility === 'private') continue;
    const { refused } = await setVisibility(tx, { jobs, payments }, author, [itemId], visibility);
    if (refused.length > 0) throw new Error(`An example is not for sale: ${refused[0]?.reason}`);
  }
}
