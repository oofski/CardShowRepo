import { readFile } from 'node:fs/promises';

import { createDatabase, type Database, itemPhotos } from '@app/db';
import { type Cut, type PhotoChecks, photoKeys } from '@app/domain';
import type { PhotoStorage } from '@app/providers';
import { and, eq, inArray, lt } from 'drizzle-orm';

import { idFor } from '../ids.ts';
import { EXAMPLES } from './examples.ts';
import type { Scene } from './filler.ts';
import { NEIGHBORS } from './neighbors.ts';

// The pictures of the test world (D73): files in the folder "pictures", as our worker has made them from the slabs and cards
// of the website. The box is a drawing.

/** One more when the files are others. Whoever has those from before gets the new ones, see renewPictures(). */
const EDITION = 2;

const slab = (radius: number): Cut => ({
  shape: 'slab',
  left: 0.08472,
  top: 0.05091,
  width: 0.83056,
  height: 0.89818,
  aspect: 0.60526,
  radius,
});
const card: Cut = {
  shape: 'card',
  left: 0.08472,
  top: 0.11909,
  width: 0.83056,
  height: 0.76182,
  aspect: 0.7136,
  radius: 0.00418,
};
/** What the worker has said about each of them (D82). null = the whole picture shows. */
export const CUTS: Readonly<Record<string, Cut | null>> = {
  mantle: slab(0.03846),
  young: slab(0.03846),
  harden: slab(0.03846),
  james: slab(0.03846),
  hachimura: slab(0.03512),
  tamarack: card,
  arkenberg: card,
  /** Old and narrow. */
  morrell: {
    ...card,
    left: 0.14514,
    top: 0.06909,
    width: 0.71042,
    height: 0.86182,
    aspect: 0.53956,
    radius: 0.00489,
  },
  box: null,
};

type Photo = Pick<typeof itemPhotos.$inferInsert, 'storedBytes' | 'checks'> & { id: string };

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
      await storage.upload(photoKeys(id, EDITION)[size], new Uint8Array(file), 'image/webp');
      return file.length;
    }),
  );
  const storedBytes = files.reduce((sum, bytes) => sum + bytes, 0);
  return { id, storedBytes, checks: checksOf(CUTS[picture] ?? null) };
}

/** Of a box nobody has looked for corners. */
const checksOf = (cut: Cut | null): PhotoChecks | null =>
  cut && {
    cornerState: 'found',
    foundCorners: null,
    warnings: [],
    measured: null,
    numbers: [],
    cut,
  };

/** It is finished, so no job has to look at it. Without an original there is nothing to make it again from. */
export async function addPicture(
  db: Pick<Database, 'insert'>,
  itemId: string,
  photo: Photo,
): Promise<void> {
  const finished = { kind: 'front', status: 'ready', rendering: EDITION } as const;
  await db
    .insert(itemPhotos)
    .values({ ...photo, itemId, ...finished })
    .onConflictDoNothing(); // an item has one front, and this one can be there already
}

/** Which picture each card has, of the shop of a tester and of all neighbors. By the id of its photo. */
function picturesBy(
  sellerUserId: string,
): Map<string, { ownerId: string; key: string; picture: string }> {
  const all = [
    ...EXAMPLES.map(({ picture }) => ({ ownerId: sellerUserId, key: picture, picture })),
    ...NEIGHBORS.flatMap(({ id: ownerId, stock }) =>
      stock.flatMap(({ key, picture }) =>
        picture === undefined ? [] : [{ ownerId, key, picture }],
      ),
    ),
  ];
  return new Map(all.map((one) => [idFor(one.ownerId, one.key), one]));
}

/**
 * Gives a world from before the files of now. One after the other, so it can stop anywhere. A photo that a tester has taken
 * is another one, and one that they have deleted does not come back.
 */
export async function renewPictures({ pool, storage, sellerUserId }: Scene): Promise<void> {
  const db = createDatabase(pool);
  const pictures = picturesBy(sellerUserId);
  const { id, rendering } = itemPhotos;
  const old = await db
    .select({ id, rendering })
    .from(itemPhotos)
    .where(and(inArray(id, [...pictures.keys()]), lt(rendering, EDITION)));
  for (const photo of old) {
    const one = pictures.get(photo.id);
    if (one === undefined) continue;
    const { id: _, ...now } = await storePicture(storage, photo.id, one.picture);
    await db
      .update(itemPhotos)
      .set({ ...now, rendering: EDITION })
      .where(and(eq(id, photo.id), eq(rendering, photo.rendering)));
    const { large, thumbnail } = photoKeys(photo.id, photo.rendering);
    await storage.remove([large, thumbnail]);
  }
}
