import { readFile } from 'node:fs/promises';

import { businessConfig } from '@app/config';
import {
  booths,
  createDatabase,
  type Database,
  itemPhotos,
  items,
  sellerAccounts,
  type Transaction,
  users,
  withTransaction,
} from '@app/db';
import { photoKeys } from '@app/domain';
import { updatePlan } from '@app/payments';
import type { PhotoStorage } from '@app/providers';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import { createAccount } from '../accounts.ts';
import { claimBooth } from '../booths.ts';
import type { Author } from '../catalog.ts';
import { HttpError } from '../errors.ts';
import { idFor } from '../ids.ts';
import { addItem, setVisibility } from '../items.ts';
import { openSellerAccount } from '../sellers.ts';
import { EXAMPLES } from './examples.ts';
import { givePair, type TestPair } from './pair.ts';
import { openShow, TEST_SHOW } from './show.ts';
import { type TestWorld, worldProblem } from './world.ts';

type Admin = Pick<typeof users.$inferSelect, 'id' | 'displayName' | 'termsAgreed'>;

/** Each upload is a request of its own. */
const UPLOADS_AT_ONCE = 4;

/**
 * Makes what is missing for an admin who wants to test (D73), and gives their two test people. Each step finds out by
 * itself whether it is done. So after a break the next try goes on, and never makes a second pair.
 *
 * @param pool of the real world, where only the ids of the two are.
 */
export async function startTesting(pool: Pool, world: TestWorld, admin: Admin) {
  const pair = await givePair(pool, admin.id);
  try {
    return await fillWorld(world, pair, admin);
  } catch (error) {
    throw worldProblem(error);
  }
}

async function fillWorld(world: TestWorld, pair: TestPair, admin: Admin) {
  const db = createDatabase(world.pool);
  const dates = await withTransaction(world.pool, openShow);
  const photos = (await areThere(db, pair))
    ? undefined
    : await storePictures(world.storage, pair.sellerId);
  await withTransaction(world.pool, async (tx) => {
    const lock = `test shop of ${pair.sellerId}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
    // Or another phone has made them at the same moment.
    if (photos !== undefined && !(await areThere(tx, pair))) {
      await makePeople(tx, pair, admin);
      await fillShop(tx, world, pair.sellerId, { photos, dates });
    } else await takeBooth(tx, pair.sellerId, dates);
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

interface Photo {
  id: string;
  storedBytes: number;
}

/** Puts the pictures of a shop into the storage. With the same names each time, so a second try leaves none over. */
async function storePictures(storage: PhotoStorage, ownerId: string): Promise<Map<string, Photo>> {
  const photos = new Map<string, Photo>();
  const uploads: (() => Promise<void>)[] = [];
  for (const { picture } of EXAMPLES) {
    const photo = { id: idFor(ownerId, picture), storedBytes: 0 };
    photos.set(picture, photo);
    for (const size of ['large', 'thumbnail'] as const) {
      uploads.push(async () => {
        const file = await readFile(new URL(`pictures/${picture}-${size}.webp`, import.meta.url));
        photo.storedBytes += file.length;
        await storage.upload(photoKeys(photo.id, 1)[size], new Uint8Array(file), 'image/webp');
      });
    }
  }
  for (let start = 0; start < uploads.length; start += UPLOADS_AT_ONCE) {
    await Promise.all(uploads.slice(start, start + UPLOADS_AT_ONCE).map((upload) => upload()));
  }
  return photos;
}

/** The longest first name that we take over. Nobody has checked how long the name of the admin is without a space. */
const NAME_LENGTH = 30;

/** With their contacts confirmed, so that they may do everything that a real person may. */
async function makePeople(tx: Transaction, pair: TestPair, admin: Admin): Promise<void> {
  // Colleagues see the shops of each other.
  const [first = ''] = admin.displayName.trim().split(/\s+/);
  const name = Array.from(first).slice(0, NAME_LENGTH).join('');
  const now = new Date();
  for (const [userId, kind, handle] of [
    [pair.buyerId, 'Buyer', 'buyer'],
    [pair.sellerId, 'Shop', 'seller'],
  ] as const) {
    const code = userId.slice(0, 6);
    // Neither of the two can belong to anybody: example.com and 555-01xx are kept free for this.
    const phone = `+120255501${String(parseInt(code, 16) % 100).padStart(2, '0')}`;
    await createAccount(tx, {
      userId,
      handle: `test_${kind.toLowerCase()}_${code}`,
      displayName: `${name}'s Test ${kind}`,
      ageConfirmed: businessConfig.minimumAge,
      termsAgreed: admin.termsAgreed ?? undefined,
      contacts: {
        email: `${handle}-${code}@example.com`,
        emailConfirmedAt: now,
        phone,
        phoneConfirmedAt: now,
      },
    });
  }
}

/**
 * Adds an example. All shops there share one catalog, and a colleague can have given the same card another player since: then
 * it is that card, as for a person who says yes to the question of the app.
 */
async function addExample(
  tx: Transaction,
  author: Author,
  { card, ...item }: Omit<(typeof EXAMPLES)[number], 'picture' | 'visibility'>,
): Promise<string> {
  const values = { ...item, ships: false };
  try {
    return (await addItem(tx, author, { ...values, card })).itemId;
  } catch (error) {
    if (!(error instanceof HttpError && error.code === 'catalog_conflict')) throw error;
    const cardId = error.details?.find(({ path }) => path === '/cardId')?.issue;
    if (cardId === undefined) throw error;
    return (await addItem(tx, author, { ...values, cardId })).itemId;
  }
}

/**
 * Gives the shop of this person a booth that the show has said yes to. Also one that has changed its booth or left the show
 * since: nobody runs this show, so nobody would ever say yes to it again.
 */
async function takeBooth(tx: Transaction, userId: string, dates: string[]): Promise<void> {
  const [shop] = await tx
    .select({ sellerId: sellerAccounts.id })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.ownerUserId, userId));
  if (shop === undefined) throw new Error('The test person has no shop');
  const { sellerId } = shop;
  const isTheirs = and(eq(booths.showId, TEST_SHOW), eq(booths.sellerId, sellerId));
  const [booth] = await tx.select().from(booths).where(isTheirs);
  if (booth?.status === 'confirmed') return;
  if (booth === undefined) await claimBooth(tx, userId, { showId: TEST_SHOW, sellerId, dates });
  // Two shops can be at one booth.
  const own = String(100 + (parseInt(userId.slice(0, 6), 16) % 900));
  const agreed = { status: 'confirmed', showAgrees: true } as const;
  await tx
    .update(booths)
    .set({ ...agreed, tableNumber: booth?.tableNumber ?? own })
    .where(isTheirs);
}

/** In the way of the app itself, so that the search, the levels and the history are as after a real person. */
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

  await takeBooth(tx, userId, dates);

  const author = { sellerId, userId };
  for (const [index, { picture, visibility, ...item }] of EXAMPLES.entries()) {
    const itemId = await addExample(tx, author, item);
    // One after the other, or they would all be of the same moment and in no order.
    const createdAt = sql`now() - make_interval(secs => ${index})`;
    await tx.update(items).set({ createdAt }).where(eq(items.id, itemId));
    // It is finished, so no job has to look at it. Without an original there is nothing to make it again from.
    const finished = { kind: 'front', status: 'ready', rendering: 1 } as const;
    const photo = photos.get(picture);
    if (photo === undefined) throw new Error('An example has no picture');
    await tx.insert(itemPhotos).values({ ...photo, itemId, ...finished });
    if (visibility === 'private') continue;
    const { refused } = await setVisibility(tx, { jobs, payments }, author, [itemId], visibility);
    if (refused.length > 0) throw new Error(`An example is not for sale: ${refused[0]?.reason}`);
  }
}
