import { businessConfig } from '@app/config';
import {
  type Database,
  hasNoJob,
  itemPhotos,
  items,
  type JobSender,
  lockItem,
  type Transaction,
  writeAudit,
} from '@app/db';
import {
  checkSide,
  type Corners,
  type Cut,
  knownCorners,
  PHOTO_KINDS,
  type PhotoKind,
  type StudioSettings,
  whiteKey,
} from '@app/domain';
import type { PhotoStorage, ProviderUnavailableError } from '@app/providers';
import { and, asc, eq, gt, inArray, ne, not, sql } from 'drizzle-orm';

import { HttpError } from './errors.ts';
import { makeLinks, type PhotoLinks } from './photo-links.ts';

type Reader = Pick<Database, 'select'>;
export type PhotoRow = typeof itemPhotos.$inferSelect;

export const noSuchPhoto = () => new HttpError(404, 'not_found', 'There is no such photo');

/** Two changes to the photos of an item wait for each other. */
async function lockFreeItem(tx: Transaction, itemId: string) {
  const item = await lockItem(tx, itemId);
  if (item === undefined) throw new HttpError(404, 'not_found', 'There is no such item');
  if (item.saleState !== 'available') {
    throw new HttpError(409, 'not_available', 'This item is reserved or sold');
  }
  return item;
}

/**
 * The photos of a seller that are not uploaded or not made yet. The next one of the same seller waits until this
 * transaction is over, so that many phones at once do not pass the limit. It has a lock of its own, because an import
 * holds the seller for seconds. Take it last: whoever has it waits for nobody else.
 */
async function countUnderWay(tx: Transaction, sellerId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`photos of ${sellerId}`}, 0))`,
  );
  const [count] = await tx
    .select({
      all: sql<number>`count(*)::int`,
      processing: sql<number>`(count(*) filter (where ${itemPhotos.status} = 'processing'))::int`,
    })
    .from(itemPhotos)
    .innerJoin(items, eq(items.id, itemPhotos.itemId))
    .where(
      // The states are spelled out, as in the index of these few photos.
      and(eq(items.sellerId, sellerId), sql`${itemPhotos.status} in ('waiting', 'processing')`),
    );
  return count ?? { all: 0, processing: 0 };
}

function refuseTooMany({ all }: { all: number }): void {
  if (all < businessConfig.photos.openPerSeller) return;
  throw new HttpError(
    409,
    'too_many_uploads',
    'Too many of your photos are on their way. Finish or delete some, or wait until some are ready',
  );
}

/** Makes room for a photo. It shows once it is uploaded and a worker has checked it. */
export async function addPhoto(
  tx: Transaction,
  { id, itemId, kind }: { id: string; itemId: string; kind: PhotoKind },
): Promise<PhotoRow> {
  const { sellerId } = await lockFreeItem(tx, itemId);
  const count = await tx.$count(
    itemPhotos,
    and(eq(itemPhotos.itemId, itemId), ne(itemPhotos.status, 'rejected')),
  );
  if (count >= businessConfig.photos.perItem) {
    throw new HttpError(409, 'too_many_photos', 'This item has as many photos as it can have');
  }
  refuseTooMany(await countUnderWay(tx, sellerId));
  const [photo] = await tx.insert(itemPhotos).values({ id, itemId, kind }).returning();
  if (photo === undefined) throw new Error('The photo was not saved');
  return photo;
}

export interface PictureChange {
  corners?: Corners | null | undefined;
  settings?: StudioSettings | undefined;
}

async function findPhoto(tx: Reader, itemId: string, photoId: string): Promise<PhotoRow> {
  const [photo] = await tx
    .select()
    .from(itemPhotos)
    .where(and(eq(itemPhotos.id, photoId), eq(itemPhotos.itemId, itemId)));
  if (photo === undefined) throw noSuchPhoto();
  return photo;
}

/**
 * The app has finished the upload. A phone with a bad connection can say it more than once. Whoever has a place can
 * always say it, however many photos are under way.
 */
export async function finishUpload(
  tx: Transaction,
  jobs: JobSender,
  itemId: string,
  photoId: string,
  change: PictureChange,
): Promise<void> {
  const { sellerId } = await lockFreeItem(tx, itemId);
  const photo = await findPhoto(tx, itemId, photoId);
  if (photo.status !== 'waiting') return;
  await startProcessing(tx, jobs, photo, change, await countUnderWay(tx, sellerId));
}

function refuseWithoutStudio(photo: PhotoRow, sealedProductId: string | null): void {
  if (photo.status === 'processing') {
    throw new HttpError(409, 'photo_busy', 'The last change is still being made. Try again soon');
  }
  if (photo.originalType === null || sealedProductId !== null) {
    throw new HttpError(
      409,
      'not_a_slab',
      'Only the front and back of a card have a studio picture',
    );
  }
}

/** Makes the studio picture of a card again, with other corners or settings. */
export async function changePicture(
  tx: Transaction,
  jobs: JobSender,
  itemId: string,
  photoId: string,
  change: PictureChange,
): Promise<void> {
  const { sellerId, sealedProductId } = await lockFreeItem(tx, itemId);
  const photo = await findPhoto(tx, itemId, photoId);
  refuseWithoutStudio(photo, sealedProductId);
  const underWay = await countUnderWay(tx, sellerId);
  refuseTooMany(underWay);
  await startProcessing(tx, jobs, photo, change, underWay);
}

/**
 * The name of the file with the studio picture on white, for other stores. Nothing about the photo changes for it, so a
 * card that is on hold or sold can have one too.
 */
export async function findWhiteKey(db: Reader, itemId: string, photoId: string): Promise<string> {
  const photo = await findPhoto(db, itemId, photoId);
  const [item] = await db
    .select({ sealedProductId: items.sealedProductId })
    .from(items)
    .where(eq(items.id, itemId));
  refuseWithoutStudio(photo, item?.sealedProductId ?? null);
  if (knownCorners(photo) === null) {
    throw new HttpError(409, 'no_studio_picture', 'Set the corners of the card first');
  }
  return whiteKey(photoId, photo.rendering);
}

/** The app asks again and again until the file is there. One job is enough for that. */
export async function startWhite(
  tx: Transaction,
  jobs: JobSender,
  itemId: string,
  photoId: string,
): Promise<void> {
  const item = await lockItem(tx, itemId); // so that two requests at once see the job of each other
  const isIdle = hasNoJob('photos.white', 'photoId', itemPhotos.id);
  const mayStart = and(eq(itemPhotos.id, photoId), isIdle);
  if (item === undefined || (await tx.$count(itemPhotos, mayStart)) === 0) return;
  const [open] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(itemPhotos)
    .innerJoin(items, eq(items.id, itemPhotos.itemId))
    .where(and(eq(items.sellerId, item.sellerId), not(isIdle)));
  await jobs.send(tx, 'photos.white', { photoId }, { priority: priorityAfter(open?.count ?? 0) });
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
  const { grader, certNumber: present } = await lockFreeItem(tx, itemId);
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
  { processing }: { processing: number },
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
  const priority = priorityAfter(processing);
  await jobs.send(tx, 'photos.process', { photoId: photo.id }, { priority });
}

/** The first ten photos of everybody come before the eleventh of anybody. `open`: how many of the same seller wait. */
const priorityAfter = (open: number) => -Math.floor(open / 10);

/** Deletes a photo and its files. An item that is sold online keeps its front. */
export async function deletePhoto(
  tx: Transaction,
  jobs: JobSender,
  itemId: string,
  photoId: string,
): Promise<void> {
  const item = await lockFreeItem(tx, itemId);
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
  links: PhotoLinks | null;
  cut: Cut | null;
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
    cut: photo.checks?.cut ?? null,
    certCheck: checkCert(item, photo),
  }));
}

export interface PublicPhoto {
  itemId: string;
  kind: PhotoKind;
  large: string;
  thumbnail: string;
  cut: Cut | null;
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
  const { id, itemId, kind, rendering, checks } = itemPhotos;
  const cut = sql<Cut | null>`${checks} -> 'cut'`;
  const rows = await db
    .select({ id, itemId, kind, rendering, cut })
    .from(itemPhotos)
    .where(
      and(
        sql`${itemId} = any(${sql.param([...itemIds])}::uuid[])`,
        sql`${kind} = any(${sql.param([...kinds])}::text[])`,
        gt(rendering, 0),
      ),
    )
    .orderBy(asc(itemPhotos.createdAt), asc(id))
    .prepare('public_photos') // see readListings()
    .execute();
  // Without its type nobody asks for the original. It shows what is around the slab, such as a home.
  const photos = rows.map((row) => ({ ...row, originalType: null }));
  const links = await makeLinks(storage, photos, onUnavailable);
  return photos
    .flatMap((photo) => {
      const { large, thumbnail } = links.get(photo.id) ?? {};
      if (large === undefined || thumbnail === undefined) return [];
      return [{ itemId: photo.itemId, kind: photo.kind, large, thumbnail, cut: photo.cut }];
    })
    .sort((a, b) => PHOTO_KINDS.indexOf(a.kind) - PHOTO_KINDS.indexOf(b.kind));
}
