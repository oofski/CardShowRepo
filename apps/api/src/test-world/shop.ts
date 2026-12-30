import { readFile } from 'node:fs/promises';

import { businessConfig } from '@app/config';
import {
  booths,
  type Database,
  itemPhotos,
  sellerAccounts,
  type Transaction,
  type users,
} from '@app/db';
import { photoKeys } from '@app/domain';
import type { PhotoStorage } from '@app/providers';
import { and, eq, sql } from 'drizzle-orm';

import { createAccount } from '../accounts.ts';
import { claimBooth } from '../booths.ts';
import type { Author } from '../catalog.ts';
import { HttpError } from '../errors.ts';
import { idFor } from '../ids.ts';
import { addItem, type TermsInput } from '../items.ts';
import type { ProductInput } from '../products.ts';
import { TEST_SHOW } from './show.ts';

// How a person of the test world gets an account, a booth, cards and pictures (D73, D80): in the way of the app itself, so
// that the search, the levels and the history are as after a real person.

/** Waits for whoever makes the same things at the same moment. Then look again what is there. */
export async function lockExamples(tx: Transaction, what: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`test ${what}`}, 0))`);
}

interface NewPerson extends Pick<typeof users.$inferSelect, 'id' | 'handle' | 'displayName'> {
  email: string;
  /** Any number. Its phone is made from it, and two people can have the same. */
  number: number;
  termsAgreed?: string | undefined;
}

/** With confirmed contacts, so that they may do everything that a real person may. */
export async function addPerson(tx: Transaction, person: NewPerson): Promise<void> {
  const { id: userId, handle, displayName, email, number, termsAgreed } = person;
  const now = new Date();
  await createAccount(tx, {
    userId,
    handle,
    displayName,
    ageConfirmed: businessConfig.minimumAge,
    termsAgreed,
    // Neither of the two can belong to anybody: example.com and 555-01xx are kept free for this.
    contacts: {
      email,
      emailConfirmedAt: now,
      phone: `+120255501${String(number % 100).padStart(2, '0')}`,
      phoneConfirmedAt: now,
    },
  });
}

/** The shop of a person, or undefined when they have none. */
export async function findShop(
  db: Pick<Database, 'select'>,
  ownerUserId: string,
): Promise<string | undefined> {
  const [shop] = await db
    .select({ id: sellerAccounts.id })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.ownerUserId, ownerUserId));
  return shop?.id;
}

/**
 * Adds an example. All shops there share one catalog, and a colleague can have given the same card another player since: then
 * it is that card, as for a person who says yes to the question of the app.
 *
 * @param clientId with it the same example is added once, whoever tries it again
 */
export async function addExample(
  tx: Transaction,
  author: Author,
  { card, ...item }: ProductInput & TermsInput & { clientId?: string },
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
 *
 * @param number of a booth, when the shop has none yet
 */
export async function takeBooth(
  tx: Transaction,
  userId: string,
  dates: string[],
  number: string,
): Promise<void> {
  const sellerId = await findShop(tx, userId);
  if (sellerId === undefined) throw new Error('The test person has no shop');
  const isTheirs = and(eq(booths.showId, TEST_SHOW), eq(booths.sellerId, sellerId));
  const [booth] = await tx.select().from(booths).where(isTheirs);
  if (booth?.status === 'confirmed') return;
  if (booth === undefined) await claimBooth(tx, userId, { showId: TEST_SHOW, sellerId, dates });
  // Two shops can be at one booth.
  const agreed = { status: 'confirmed', showAgrees: true } as const;
  await tx
    .update(booths)
    .set({ ...agreed, tableNumber: booth?.tableNumber ?? number })
    .where(isTheirs);
}

type Photo = Pick<typeof itemPhotos.$inferInsert, 'storedBytes'> & { id: string };

/** Each picture is two uploads, and each upload is a request of its own. */
const PICTURES_AT_ONCE = 2;

/**
 * Puts the pictures of a shop into the storage, before anybody can see its cards. With the same names each time, so a second
 * try leaves none over.
 *
 * @param pictures of which card (by a key that no other card of this shop has) and which one of the folder "pictures"
 * @returns the photos, by the same keys
 */
export async function storePictures(
  storage: PhotoStorage,
  ownerId: string,
  pictures: readonly { key: string; picture: string }[],
): Promise<Map<string, Photo>> {
  const photos = new Map<string, Photo>();
  for (let start = 0; start < pictures.length; start += PICTURES_AT_ONCE) {
    await Promise.all(
      pictures.slice(start, start + PICTURES_AT_ONCE).map(async ({ key, picture }) => {
        photos.set(key, await storePicture(storage, idFor(ownerId, key), picture));
      }),
    );
  }
  return photos;
}

/** One of them, in both sizes. */
async function storePicture(storage: PhotoStorage, id: string, picture: string): Promise<Photo> {
  const files = await Promise.all(
    (['large', 'thumbnail'] as const).map(async (size) => {
      const file = await readFile(new URL(`pictures/${picture}-${size}.webp`, import.meta.url));
      await storage.upload(photoKeys(id, 1)[size], new Uint8Array(file), 'image/webp');
      return file.length;
    }),
  );
  return { id, storedBytes: files.reduce((sum, bytes) => sum + bytes, 0) };
}

/** It is finished, so no job has to look at it. Without an original there is nothing to make it again from. */
export async function addPicture(
  db: Pick<Database, 'insert'>,
  itemId: string,
  photo: Photo,
): Promise<void> {
  const finished = { kind: 'front', status: 'ready', rendering: 1 } as const;
  await db
    .insert(itemPhotos)
    .values({ ...photo, itemId, ...finished })
    .onConflictDoNothing(); // an item has one front, and this one can be there already
}
