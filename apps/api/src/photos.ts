import { businessConfig } from '@app/config';
import { type Database, itemPhotos, items, type JobSender, type Transaction } from '@app/db';
import {
  checkSide,
  type Corners,
  PHOTO_KINDS,
  photoKeys,
  type PhotoKind,
  type StudioSettings,
} from '@app/domain';
import { type PhotoStorage, ProviderUnavailableError } from '@app/providers';
import { and, asc, eq, gt, inArray, ne } from 'drizzle-orm';

import { writeAudit } from './audit.ts';
import { HttpError } from './errors.ts';

type Reader = Pick<Database, 'select'>;
export type PhotoRow = typeof itemPhotos.$inferSelect;

export const noSuchPhoto = () => new HttpError(404, 'not_found', 'There is no such photo');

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
): Promise<void> {
  await lockItem(tx, itemId);
  const photo = await findPhoto(tx, itemId, photoId);
  if (photo.status === 'waiting') await startProcessing(tx, jobs, photo, change);
}

/** Makes the studio picture of a slab again, with other corners or settings. */
export async function changePicture(
  tx: Transaction,
  jobs: JobSender,
  itemId: string,
  photoId: string,
  change: PictureChange,
): Promise<void> {
  const { grader } = await lockItem(tx, itemId);
  const photo = await findPhoto(tx, itemId, photoId);
  if (photo.status === 'processing') {
    throw new HttpError(409, 'photo_busy', 'The last change is still being made. Try again soon');
  }
  if (photo.originalType === null || grader === null) {
    throw new HttpError(
      409,
      'not_a_slab',
      'Only the front and back of a slab have a studio picture',
    );
  }
  await startProcessing(tx, jobs, photo, change);
}

/**
 * A person has compared the number on the label with that of the item, because we could not read it. It
 * counts for this photo and this number only.
 */
export async function confirmCert(
  tx: Transaction,
  userId: string,
  itemId: string,
  photoId: string,
  certNumber: string,
): Promise<void> {
  const { grader, certNumber: present } = await lockItem(tx, itemId);
  const photo = await findPhoto(tx, itemId, photoId);
  if (grader === null || present !== certNumber) {
    throw new HttpError(
      409,
      'version_conflict',
      'The number of the item has changed. Load it again',
    );
  }
  const check = checkCert({ grader, certNumber }, photo);
  if (check === null || check === 'differs') {
    throw new HttpError(
      409,
      check === null ? 'not_a_slab' : 'cert_differs',
      'Only for the front or back of a slab whose number we could not read',
    );
  }
  if (check !== 'unreadable') return;
  await tx.update(itemPhotos).set({ confirmedCert: certNumber }).where(eq(itemPhotos.id, photoId));
  await writeAudit(tx, {
    actorId: userId,
    action: 'item.cert_confirmed',
    entity: 'item',
    entityId: itemId,
    after: { photoId, grader, certNumber },
  });
}

async function startProcessing(
  tx: Transaction,
  jobs: JobSender,
  photo: PhotoRow,
  { corners, settings }: PictureChange,
): Promise<void> {
  await tx
    .update(itemPhotos)
    .set({
      status: 'processing',
      ...(corners === undefined ? {} : { corners }),
      // Without what we found before, the worker looks again.
      ...(corners === null && photo.checks !== null
        ? { checks: { ...photo.checks, foundCorners: null } }
        : {}),
      ...(settings === undefined ? {} : { settings }),
    })
    .where(eq(itemPhotos.id, photo.id));
  await jobs.send(tx, 'photos.process', { photoId: photo.id });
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

export const CERT_CHECKS = ['match', 'differs', 'unreadable', 'confirmed'] as const;
export type CertCheck = (typeof CERT_CHECKS)[number];

/** null = not the finished photo of a slab, or the item has no number. */
function checkCert(
  { grader, certNumber }: Pick<typeof items.$inferSelect, 'grader' | 'certNumber'>,
  { checks, confirmedCert }: PhotoRow,
): CertCheck | null {
  if (checks === null || grader === null || certNumber === null) return null;
  const check = checkSide({ grader, certNumber }, checks.numbers);
  return check === 'unreadable' && confirmedCert === certNumber ? 'confirmed' : check;
}

export interface PhotoView extends PhotoRow {
  links: { large: string; thumbnail: string; original: string | null } | null;
  certCheck: CertCheck | null;
}

/**
 * Photos with links to look at them, the oldest first. When the storage does not answer, the links are
 * missing and the rest of the inventory still works, because a seller at a show needs it.
 */
export async function loadPhotos(
  db: Reader,
  storage: PhotoStorage,
  where: { itemIds: readonly string[] } | { photoId: string },
  onUnavailable: (error: ProviderUnavailableError) => void,
): Promise<PhotoView[]> {
  if ('itemIds' in where && where.itemIds.length === 0) return [];
  const rows = await db
    .select({ photo: itemPhotos, item: { grader: items.grader, certNumber: items.certNumber } })
    .from(itemPhotos)
    .innerJoin(items, eq(items.id, itemPhotos.itemId))
    .where(
      'itemIds' in where
        ? inArray(itemPhotos.itemId, [...where.itemIds])
        : eq(itemPhotos.id, where.photoId),
    )
    .orderBy(asc(itemPhotos.createdAt), asc(itemPhotos.id));
  const photos = rows.map((row) => row.photo);
  const links = await makeLinks(storage, photos, onUnavailable);
  return rows.map(({ photo, item }) => ({
    ...photo,
    links: links.get(photo.id) ?? null,
    certCheck: checkCert(item, photo),
  }));
}

export interface PublicPhoto {
  itemId: string;
  kind: PhotoKind;
  large: string;
  thumbnail: string;
}

/**
 * The finished photos of published items, as everyone sees them: the front, the back, and then the others.
 * None when the storage does not answer.
 */
export async function loadPublicPhotos(
  db: Reader,
  storage: PhotoStorage,
  { itemIds, kinds = PHOTO_KINDS }: { itemIds: readonly string[]; kinds?: readonly PhotoKind[] },
  onUnavailable: (error: ProviderUnavailableError) => void,
): Promise<PublicPhoto[]> {
  if (itemIds.length === 0) return [];
  const { id, itemId, kind, rendering } = itemPhotos;
  const rows = await db
    .select({ id, itemId, kind, rendering })
    .from(itemPhotos)
    .where(and(inArray(itemId, [...itemIds]), inArray(kind, [...kinds]), gt(rendering, 0)))
    .orderBy(asc(itemPhotos.createdAt), asc(id));
  // Without its type nobody asks for the original. It shows what is around the slab, such as a home.
  const photos = rows.map((row) => ({ ...row, originalType: null }));
  const links = await makeLinks(storage, photos, onUnavailable);
  return photos
    .flatMap((photo) => {
      const { large, thumbnail } = links.get(photo.id) ?? {};
      if (large === undefined || thumbnail === undefined) return [];
      return [{ itemId: photo.itemId, kind: photo.kind, large, thumbnail }];
    })
    .sort((a, b) => PHOTO_KINDS.indexOf(a.kind) - PHOTO_KINDS.indexOf(b.kind));
}

async function makeLinks(
  storage: PhotoStorage,
  photos: readonly Pick<PhotoRow, 'id' | 'rendering' | 'originalType'>[],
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
