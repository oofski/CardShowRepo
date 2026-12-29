import { createDatabase, itemPhotos, items } from '@app/db';
import { knownCorners, photoKeys, whiteKey } from '@app/domain';
import { and, eq, isNull } from 'drizzle-orm';

import { type PhotoDependencies, TIMEOUT_MS } from './process.ts';
import { runWhite } from './run.ts';

/**
 * Makes the picture of a card on white, which its seller has asked for to upload it to another store. It only adds a file,
 * which photos.clean deletes after some hours: the photo itself, its settings and what buyers see stay as they are. The
 * job can run twice. When the photo is deleted or made again in the meantime, it leaves nothing.
 */
export async function makeWhite(
  { pool, storage }: Omit<PhotoDependencies, 'jobs'>,
  photoId: string,
  signal: AbortSignal,
): Promise<void> {
  const db = createDatabase(pool);
  const isReady = and(eq(itemPhotos.id, photoId), eq(itemPhotos.status, 'ready'));
  const [row] = await db
    .select({ photo: itemPhotos })
    .from(itemPhotos)
    .innerJoin(items, eq(items.id, itemPhotos.itemId))
    .where(and(isReady, isNull(items.sealedProductId)));
  const known = row && knownCorners(row.photo);
  if (!known || row.photo.originalType === null) return;
  const { rendering, checks } = row.photo;
  const file = await storage.download(photoKeys(photoId, rendering).original);
  if (file === undefined || file === 'too_large') return; // it was just deleted

  // As in the picture that buyers see, also when somebody has changed since then whether the card is graded.
  const shape = checks?.measured ? 'slab' : 'card';
  const { corners } = known;
  const made = await runWhite(
    { file, white: { shape, corners } },
    { timeoutMs: TIMEOUT_MS, signal },
  );
  const key = whiteKey(photoId, rendering);
  await storage.upload(key, new Uint8Array(made), 'image/jpeg');
  const isStillShown = and(isReady, eq(itemPhotos.rendering, rendering));
  if ((await db.$count(itemPhotos, isStillShown)) === 0) await storage.remove([key]);
}
