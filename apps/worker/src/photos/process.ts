import { businessConfig } from '@app/config';
import {
  createDatabase,
  type Database,
  disputeEvidence,
  hasNoJob,
  itemPhotos,
  items,
  type JobSender,
  type Transaction,
  withTransaction,
} from '@app/db';
import { DEFAULT_STUDIO_SETTINGS, knownCorners, photoKeys, uploadKey, whiteKey } from '@app/domain';
import type { PhotoStorage } from '@app/providers';
import { and, eq, gt, lt, ne, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import { BadPhotoError, type PhotoProblem } from './decode.ts';
import type { PictureRequest } from './pictures.ts';
import { runPictures } from './run.ts';

export interface PhotoDependencies {
  pool: Pool;
  storage: PhotoStorage;
  jobs: Pick<JobSender, 'send'>;
}

export type Made = Awaited<ReturnType<typeof runPictures>>;

/** The slowest photo that we accept takes a few seconds. */
export const TIMEOUT_MS = 20_000;

/**
 * Checks an upload and makes its pictures, or makes them again from the original of a slab. The job can
 * run twice, or while the photo is deleted, so it only saves its result when nothing has changed.
 */
export async function processPhoto(
  { pool, storage, jobs }: PhotoDependencies,
  photoId: string,
  signal: AbortSignal,
): Promise<void> {
  const db = createDatabase(pool);
  const [row] = await db
    .select({
      photo: itemPhotos,
      grader: items.grader,
      certNumber: items.certNumber,
      sealedProductId: items.sealedProductId,
    })
    .from(itemPhotos)
    .innerJoin(items, eq(items.id, itemPhotos.itemId))
    .where(and(eq(itemPhotos.id, photoId), eq(itemPhotos.status, 'processing')));
  if (row === undefined) {
    // Done already. Or the photo is gone, and an earlier try may have left files.
    if ((await db.$count(itemPhotos, eq(itemPhotos.id, photoId))) === 0) {
      await removePhotos(storage, [photoId]);
    }
    return;
  }
  const { photo, grader, certNumber, sealedProductId } = row;
  const old = photoKeys(photoId, photo.rendering);
  const isAgain = photo.originalType !== null;
  if (isAgain && sealedProductId !== null) {
    // The item is no card any more. Keep the picture and the original, in case that was a mistake.
    await db.update(itemPhotos).set({ status: 'ready' }).where(eq(itemPhotos.id, photoId));
    return;
  }

  let made: Made;
  try {
    const slab =
      sealedProductId !== null || photo.kind === 'other'
        ? null
        : {
            shape: grader === null ? ('card' as const) : ('slab' as const),
            number: grader === null || certNumber === null ? null : { grader, certNumber },
            corners: knownCorners(photo),
            settings: photo.settings ?? DEFAULT_STUDIO_SETTINGS,
          };
    const file = isAgain ? old.original : uploadKey(photoId);
    made = await makePicturesOf(storage, file, slab, signal);
  } catch (error) {
    if (!(error instanceof BadPhotoError)) throw error;
    await reject(db, photoId, error.problem);
    await storage.remove([uploadKey(photoId)]);
    return;
  }

  const rendering = photo.rendering + 1;
  const keys = photoKeys(photoId, rendering);
  const { large, thumbnail, original, corners, checks } = made.pictures;
  await Promise.all([
    storePictures(storage, keys, made),
    original === null || isAgain
      ? undefined
      : storage.upload(keys.original, new Uint8Array(original.file), original.type),
  ]);

  const isSaved = await withTransaction(pool, async (tx) => {
    // The API locks the item too when its photos change.
    await tx.select({ id: items.id }).from(items).where(eq(items.id, photo.itemId)).for('update');
    const [current] = await tx.select().from(itemPhotos).where(eq(itemPhotos.id, photoId));
    if (current?.status !== 'processing' || current.rendering !== photo.rendering) return false;
    if (photo.kind !== 'other' && !(await takePlace(tx, jobs, photo))) return false;
    await tx
      .update(itemPhotos)
      .set({
        status: 'ready',
        problem: null,
        rendering,
        corners,
        checks: checks === null ? null : { ...checks, numbers: made.numbers },
        originalType: original?.type ?? null,
        storedBytes: large.length + thumbnail.length + (original?.file.length ?? 0),
      })
      .where(eq(itemPhotos.id, photoId));
    return true;
  });
  if (isSaved) {
    const white = whiteKey(photoId, photo.rendering);
    const replaced = photo.rendering === 0 ? [] : [old.large, old.thumbnail, white];
    await storage.remove([uploadKey(photoId), ...replaced]);
  } else if ((await db.$count(itemPhotos, eq(itemPhotos.id, photoId))) === 0) {
    await removePhotos(storage, [photoId]); // deleted in the meantime, or a newer one is shown
  }
}

/** Makes the pictures of a file in the storage. Throws BadPhotoError when the file is to blame. */
export async function makePicturesOf(
  storage: PhotoStorage,
  key: string,
  slab: PictureRequest['slab'],
  signal: AbortSignal,
): Promise<Made> {
  const file = await storage.download(key);
  if (file === undefined) throw new BadPhotoError('missing');
  if (file === 'too_large') throw new BadPhotoError('too_large');
  return runTwice({ file, slab }, signal);
}

/** What people see. */
export async function storePictures(
  storage: PhotoStorage,
  keys: { large: string; thumbnail: string },
  { pictures }: Made,
): Promise<void> {
  await Promise.all([
    storage.upload(keys.large, new Uint8Array(pictures.large), 'image/webp'),
    storage.upload(keys.thumbnail, new Uint8Array(pictures.thumbnail), 'image/webp'),
  ]);
}

/**
 * A photo process that ends by itself is not the fault of the storage, and trying it for minutes would
 * keep all other photos waiting. After the second time the file is to blame.
 */
async function runTwice(request: PictureRequest, signal: AbortSignal): Promise<Made> {
  const options = { timeoutMs: TIMEOUT_MS, signal };
  try {
    return await runPictures(request, options);
  } catch (error) {
    if (error instanceof BadPhotoError || signal.aborted) throw error;
  }
  try {
    return await runPictures(request, options);
  } catch (error) {
    if (error instanceof BadPhotoError || signal.aborted) throw error;
    throw new BadPhotoError('failed');
  }
}

/**
 * Lets a new front take the place of the one that shows. When that one is newer, because this job was
 * late, it is the other way around, and this photo goes. false = it is gone.
 */
async function takePlace(
  tx: Transaction,
  jobs: Pick<JobSender, 'send'>,
  photo: typeof itemPhotos.$inferSelect,
): Promise<boolean> {
  const [shown] = await tx
    .select({
      id: itemPhotos.id,
      isNewer: sql<boolean>`${itemPhotos.createdAt} > (
        select mine.created_at from ${itemPhotos} mine where mine.id = ${photo.id}
      )`,
    })
    .from(itemPhotos)
    .where(
      and(
        eq(itemPhotos.itemId, photo.itemId),
        eq(itemPhotos.kind, photo.kind),
        ne(itemPhotos.id, photo.id),
        gt(itemPhotos.rendering, 0),
      ),
    );
  if (shown === undefined) return true;
  const loser = shown.isNewer ? photo.id : shown.id;
  await tx.delete(itemPhotos).where(eq(itemPhotos.id, loser));
  await jobs.send(tx, 'photos.remove', { photoIds: [loser] });
  return !shown.isNewer;
}

/** A photo that already has a picture keeps it. */
async function reject(db: Database, photoId: string, problem: PhotoProblem): Promise<void> {
  const isWaiting = and(eq(itemPhotos.id, photoId), eq(itemPhotos.status, 'processing'));
  await db
    .update(itemPhotos)
    .set({
      status: sql`case when ${itemPhotos.rendering} > 0 then 'ready' else 'rejected' end`,
      problem,
    })
    .where(isWaiting);
}

/** Deletes every file of these photos, also their pictures on white. */
export async function removePhotos(
  storage: PhotoStorage,
  photoIds: readonly string[],
): Promise<void> {
  for (const photoId of photoIds) {
    // More than this many pictures of one photo do not exist: old ones are removed as we go.
    const files = (await storage.list(photoKeys(photoId, 0).folder, 100)).map((file) => file.key);
    const white = files.flatMap((key) => {
      const rendering = /(\d+)-large\.webp$/.exec(key)?.[1];
      return rendering === undefined ? [] : [whiteKey(photoId, Number(rendering))];
    });
    await storage.remove([uploadKey(photoId), ...files, ...white]);
  }
}

const MINUTE_MS = 60_000;
/** An upload link is valid for two hours, and an upload that has started can take a little longer. */
const UPLOAD_MS = 180 * MINUTE_MS;
/** Longer than a worker takes for one photo. */
const PROCESSING_MS = 15 * MINUTE_MS;

/**
 * Forgets uploads that nobody finished, and photos whose job has failed for good. Also deletes files that
 * arrived after their photo was dealt with, because an upload link works again once the file is gone.
 */
export async function cleanPhotos({
  pool,
  storage,
}: Omit<PhotoDependencies, 'jobs'>): Promise<void> {
  const db = createDatabase(pool);
  const before = (age: number) => lt(itemPhotos.updatedAt, new Date(Date.now() - age));
  await db.delete(itemPhotos).where(and(eq(itemPhotos.status, 'waiting'), before(UPLOAD_MS)));
  // A photo can wait longer than this when many come at once, or while no worker runs.
  const isStuck = and(
    eq(itemPhotos.status, 'processing'),
    before(PROCESSING_MS),
    hasNoJob('photos.process', 'photoId', itemPhotos.id),
  );
  const stuck = await db.select({ id: itemPhotos.id }).from(itemPhotos).where(isStuck);
  for (const { id } of stuck) await reject(db, id, 'failed');
  await cleanEvidence(db, storage);

  await cleanUploads(db, storage);
  await cleanWhite(storage);

  const rejectedMs = businessConfig.photos.showRejectedMinutes * MINUTE_MS;
  const isOld = and(eq(itemPhotos.status, 'rejected'), before(rejectedMs));
  const old = await db.select({ id: itemPhotos.id }).from(itemPhotos).where(isOld);
  for (const { id } of old) {
    await removePhotos(storage, [id]); // a try that failed halfway can have left a picture
    await db.delete(itemPhotos).where(eq(itemPhotos.id, id));
  }
}

/** The same for the photos of disputes. The rejected ones stay in the table, without files. */
async function cleanEvidence(db: Database, storage: PhotoStorage): Promise<void> {
  const { id, status, updatedAt } = disputeEvidence;
  const before = (age: number) => lt(updatedAt, new Date(Date.now() - age));
  await db.delete(disputeEvidence).where(and(eq(status, 'waiting'), before(UPLOAD_MS)));
  const isStuck = and(
    eq(status, 'processing'),
    before(PROCESSING_MS),
    hasNoJob('evidence.process', 'evidenceId', id),
  );
  const stuck = await db
    .update(disputeEvidence)
    .set({ status: 'rejected', problem: 'failed' })
    .where(isStuck)
    .returning({ id });
  await removePhotos(
    storage,
    stuck.map((photo) => photo.id), // a try that failed halfway can have left a picture
  );
}

const PAGE = 1_000;
const isOldFile = (file: { createdAt: Date }) => file.createdAt.getTime() < Date.now() - UPLOAD_MS;

/** The pictures on white for other stores. Whoever has asked for one has saved it by then, or asks again. */
async function cleanWhite(storage: PhotoStorage): Promise<void> {
  for (;;) {
    const old = (await storage.list('white', PAGE)).filter(isOldFile); // the oldest come first
    await storage.remove(old.map((file) => file.key));
    if (old.length < PAGE) return;
  }
}

async function cleanUploads(db: Database, storage: PhotoStorage): Promise<void> {
  for (;;) {
    const files = await storage.list('incoming', PAGE);
    const old = files.filter(isOldFile);
    // Even now a photo can still be waiting for its turn.
    const waiting = [
      ...(await db
        .select({ id: itemPhotos.id })
        .from(itemPhotos)
        .where(eq(itemPhotos.status, 'processing'))),
      ...(await db
        .select({ id: disputeEvidence.id })
        .from(disputeEvidence)
        .where(eq(disputeEvidence.status, 'processing'))),
    ];
    const needed = new Set(waiting.map((photo) => uploadKey(photo.id)));
    const useless = old.map((file) => file.key).filter((key) => !needed.has(key));
    await storage.remove(useless);
    if (useless.length === 0 || files.length < PAGE) return;
  }
}
