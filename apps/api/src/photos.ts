import { businessConfig } from '@app/config';
import { type Database, itemPhotos, items, type JobSender, type Transaction } from '@app/db';
import { type Corners, photoKeys, type PhotoKind, type StudioSettings } from '@app/domain';
import { type PhotoStorage, ProviderUnavailableError } from '@app/providers';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';

import { HttpError } from './errors.ts';

type Reader = Pick<Database, 'select'>;
export type PhotoRow = typeof itemPhotos.$inferSelect;

const noSuchPhoto = () => new HttpError(404, 'not_found', 'There is no such photo');

/** Locks the item, so that two changes to its photos wait for each other. */
async function lockItem(tx: Transaction, itemId: string) {
  const [item] = await tx.select().from(items).where(eq(items.id, itemId)).for('update');
  if (item === undefined) throw new HttpError(404, 'not_found', 'There is no such item');
  if (item.saleState !== 'available') {
    throw new HttpError(409, 'not_available', 'This item is reserved or sold');
  }
  return item;
}

/** Makes room for a photo. It shows once it is uploaded and a worker has checked it. */
export async function addPhoto(
  tx: Transaction,
  { id, itemId, kind }: { id: string; itemId: string; kind: PhotoKind },
): Promise<PhotoRow> {
  await lockItem(tx, itemId);
  const count = await tx.$count(
    itemPhotos,
    and(eq(itemPhotos.itemId, itemId), ne(itemPhotos.status, 'rejected')),
  );
  if (count >= businessConfig.photos.perItem) {
    throw new HttpError(409, 'too_many_photos', 'This item has as many photos as it can have');
  }
  const [photo] = await tx.insert(itemPhotos).values({ id, itemId, kind }).returning();
  if (photo === undefined) throw new Error('The photo was not saved');
  return photo;
}

export interface PictureChange {
  corners?: Corners | null | undefined;
  settings?: StudioSettings | undefined;
}

async function findPhoto(tx: Transaction, itemId: string, photoId: string): Promise<PhotoRow> {
  const [photo] = await tx
    .select()
    .from(itemPhotos)
    .where(and(eq(itemPhotos.id, photoId), eq(itemPhotos.itemId, itemId)));
  if (photo === undefined) throw noSuchPhoto();
  return photo;
}

/** The app has finished the upload. A phone with a bad connection can say it more than once. */
export async function finishUpload(
  tx: Transaction,
  jobs: JobSender,
  itemId: string,
  photoId: string,
  change: PictureChange,
): Promise<PhotoRow> {
  await lockItem(tx, itemId);
  const photo = await findPhoto(tx, itemId, photoId);
  return photo.status === 'waiting' ? startProcessing(tx, jobs, photo, change) : photo;
}

/** Makes the studio picture of a slab again, with other corners or settings. */
export async function changePicture(
  tx: Transaction,
  jobs: JobSender,
  itemId: string,
  photoId: string,
  change: PictureChange,
): Promise<PhotoRow> {
  await lockItem(tx, itemId);
  const photo = await findPhoto(tx, itemId, photoId);
  if (photo.originalType === null || photo.status !== 'ready') {
    throw new HttpError(409, 'not_a_slab', 'Only a finished photo of a slab can be changed');
  }
  return startProcessing(tx, jobs, photo, change);
}

async function startProcessing(
  tx: Transaction,
  jobs: JobSender,
  photo: PhotoRow,
  { corners, settings }: PictureChange,
): Promise<PhotoRow> {
  const [updated] = await tx
    .update(itemPhotos)
    .set({
      status: 'processing',
      ...(corners === undefined ? {} : { corners }),
      ...(settings === undefined ? {} : { settings }),
    })
    .where(eq(itemPhotos.id, photo.id))
    .returning();
  if (updated === undefined) throw noSuchPhoto();
  await jobs.send(tx, 'photos.process', { photoId: photo.id });
  return updated;
}

/** Deletes a photo and its files. An item that is sold online keeps its front. */
export async function deletePhoto(
  tx: Transaction,
  jobs: JobSender,
  itemId: string,
  photoId: string,
): Promise<void> {
  const item = await lockItem(tx, itemId);
  const photo = await findPhoto(tx, itemId, photoId);
  const isShownFront = photo.kind === 'front' && photo.rendering > 0;
  if (isShownFront && item.visibility === 'live' && item.ships) {
    throw new HttpError(409, 'photo_required', 'Take the item down first, or replace the photo');
  }
  await tx.delete(itemPhotos).where(eq(itemPhotos.id, photoId));
  await jobs.send(tx, 'photos.remove', { photoIds: [photoId] });
}

/** Call it before the item is deleted: the database deletes its photos with it, but not the files. */
export async function removePhotoFiles(
  tx: Transaction,
  jobs: JobSender,
  itemId: string,
): Promise<void> {
  const photos = await tx
    .select({ id: itemPhotos.id })
    .from(itemPhotos)
    .where(eq(itemPhotos.itemId, itemId));
  if (photos.length === 0) return;
  await jobs.send(tx, 'photos.remove', { photoIds: photos.map((photo) => photo.id) });
}

/** Whether there is a front to show (LIST-5). */
export async function itemsWithFront(db: Reader, itemIds: readonly string[]): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const fronts = await db
    .select({ itemId: itemPhotos.itemId })
    .from(itemPhotos)
    .where(
      and(
        inArray(itemPhotos.itemId, [...itemIds]),
        eq(itemPhotos.kind, 'front'),
        ne(itemPhotos.rendering, 0),
      ),
    );
  return new Set(fronts.map((photo) => photo.itemId));
}

export interface PhotoView extends PhotoRow {
  links: { large: string; thumbnail: string; original: string | null } | null;
}

/**
 * The photos of some items with links to look at them. When the storage does not answer, the links are
 * missing and the rest of the inventory still works, because a seller at a show needs it.
 */
export async function loadPhotos(
  db: Reader,
  storage: PhotoStorage,
  itemIds: readonly string[],
  onUnavailable: (error: ProviderUnavailableError) => void,
): Promise<Map<string, PhotoView[]>> {
  const byItem = new Map<string, PhotoView[]>();
  if (itemIds.length === 0) return byItem;
  const photos = await db
    .select()
    .from(itemPhotos)
    .where(inArray(itemPhotos.itemId, [...itemIds]))
    .orderBy(asc(itemPhotos.createdAt), asc(itemPhotos.id));
  const links = await makeLinks(storage, photos, onUnavailable);
  for (const photo of photos) {
    const list = byItem.get(photo.itemId) ?? [];
    list.push({ ...photo, links: links.get(photo.id) ?? null });
    byItem.set(photo.itemId, list);
  }
  return byItem;
}

export async function makeLinks(
  storage: PhotoStorage,
  photos: readonly PhotoRow[],
  onUnavailable: (error: ProviderUnavailableError) => void,
): Promise<Map<string, NonNullable<PhotoView['links']>>> {
  const shown = photos
    .filter((photo) => photo.rendering > 0)
    .map((photo) => ({ photo, keys: photoKeys(photo.id, photo.rendering) }));
  const result = new Map<string, NonNullable<PhotoView['links']>>();
  if (shown.length === 0) return result;
  let links: Map<string, string>;
  try {
    links = await storage.createViewLinks(
      shown.flatMap(({ photo, keys }) => [
        keys.large,
        keys.thumbnail,
        ...(photo.originalType === null ? [] : [keys.original]),
      ]),
      businessConfig.photos.viewLinkMinutes * 60,
    );
  } catch (error) {
    if (!(error instanceof ProviderUnavailableError)) throw error;
    onUnavailable(error);
    return result;
  }
  for (const { photo, keys } of shown) {
    const [large, thumbnail] = [links.get(keys.large), links.get(keys.thumbnail)];
    if (large === undefined || thumbnail === undefined) continue;
    result.set(photo.id, { large, thumbnail, original: links.get(keys.original) ?? null });
  }
  return result;
}
