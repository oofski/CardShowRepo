import {
  createDatabase,
  type Database,
  itemPhotos,
  items,
  type JobSender,
  type Transaction,
  withTransaction,
} from '@app/db';
import { DEFAULT_STUDIO_SETTINGS, photoKeys, uploadKey } from '@app/domain';
import type { PhotoStorage } from '@app/providers';
import { and, eq, gt, lt, ne, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import { BadPhotoError, type PhotoProblem } from './decode.ts';
import type { Pictures } from './pictures.ts';
import { runPictures } from './run.ts';

export interface PhotoDependencies {
  pool: Pool;
  storage: PhotoStorage;
  jobs: Pick<JobSender, 'send'>;
}

/** The slowest photo that we accept takes a few seconds. */
const TIMEOUT_MS = 20_000;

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
    .select({ photo: itemPhotos, grader: items.grader })
    .from(itemPhotos)
    .innerJoin(items, eq(items.id, itemPhotos.itemId))
    .where(and(eq(itemPhotos.id, photoId), eq(itemPhotos.status, 'processing')));
  if (row === undefined) return;
  const { photo, grader } = row;
  const old = photoKeys(photoId, photo.rendering);
  const isAgain = photo.originalType !== null;

  let pictures: Pictures;
  try {
    const file = await storage.download(isAgain ? old.original : uploadKey(photoId));
    if (file === undefined) throw new BadPhotoError('missing');
    if (file === 'too_large') throw new BadPhotoError('too_large');
    const slab = grader !== null && photo.kind !== 'other';
    const { corners, settings } = photo;
    pictures = await runPictures(
      { file, slab: slab ? { corners, settings: settings ?? DEFAULT_STUDIO_SETTINGS } : null },
      { timeoutMs: TIMEOUT_MS, signal },
    );
  } catch (error) {
    if (!(error instanceof BadPhotoError)) throw error;
    await reject(db, photoId, error.problem);
    await storage.remove([uploadKey(photoId)]);
    return;
  }

  const rendering = photo.rendering + 1;
  const keys = photoKeys(photoId, rendering);
  const { large, thumbnail, original, checks } = pictures;
  const bytes = (file: Buffer) => new Uint8Array(file);
  await Promise.all([
    storage.upload(keys.large, bytes(large), 'image/webp'),
    storage.upload(keys.thumbnail, bytes(thumbnail), 'image/webp'),
    ...(original === null || isAgain
      ? []
      : [storage.upload(keys.original, bytes(original.file), original.type)]),
  ]);

  const isSaved = await withTransaction(pool, async (tx) => {
    // The API locks the item too when its photos change.
    await tx.select({ id: items.id }).from(items).where(eq(items.id, photo.itemId)).for('update');
    const [current] = await tx.select().from(itemPhotos).where(eq(itemPhotos.id, photoId));
    if (current?.status !== 'processing' || current.rendering !== photo.rendering) return false;
    if (photo.kind !== 'other') await removeOldSide(tx, jobs, photo);
    await tx
      .update(itemPhotos)
      .set({
        status: 'ready',
        problem: null,
        rendering,
        checks,
        originalType: original?.type ?? null,
        storedBytes: large.length + thumbnail.length + (original?.file.length ?? 0),
      })
      .where(eq(itemPhotos.id, photoId));
    return true;
  });
  if (isSaved) {
    const replaced = photo.rendering === 0 ? [] : [old.large, old.thumbnail];
    await storage.remove([uploadKey(photoId), ...replaced]);
  } else if ((await db.$count(itemPhotos, eq(itemPhotos.id, photoId))) === 0) {
    await removePhotos(storage, [photoId]); // someone has deleted it in the meantime
  }
}

/** A new front takes the place of the old one. */
async function removeOldSide(
  tx: Transaction,
  jobs: Pick<JobSender, 'send'>,
  { id, itemId, kind }: typeof itemPhotos.$inferSelect,
): Promise<void> {
  const replaced = await tx
    .delete(itemPhotos)
    .where(
      and(
        eq(itemPhotos.itemId, itemId),
        eq(itemPhotos.kind, kind),
        ne(itemPhotos.id, id),
        gt(itemPhotos.rendering, 0),
      ),
    )
    .returning({ id: itemPhotos.id });
  if (replaced.length === 0) return;
  await jobs.send(tx, 'photos.remove', { photoIds: replaced.map((photo) => photo.id) });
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

/** Deletes every file of these photos. */
export async function removePhotos(
  storage: PhotoStorage,
  photoIds: readonly string[],
): Promise<void> {
  for (const photoId of photoIds) {
    // More than this many pictures of one photo do not exist: old ones are removed as we go.
    const files = await storage.list(photoKeys(photoId, 0).folder, 100);
    await storage.remove([uploadKey(photoId), ...files.map((file) => file.key)]);
  }
}

const HOUR_MS = 3_600_000;
/** An upload link is valid for two hours, and an upload that has started can take a little longer. */
const UPLOAD_MS = 3 * HOUR_MS;
/** By then all tries of a job are over. */
const PROCESSING_MS = HOUR_MS / 4;
const REJECTED_MS = 7 * 24 * HOUR_MS;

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
  await db.delete(itemPhotos).where(and(eq(itemPhotos.status, 'rejected'), before(REJECTED_MS)));
  const stuck = await db
    .select({ id: itemPhotos.id })
    .from(itemPhotos)
    .where(and(eq(itemPhotos.status, 'processing'), before(PROCESSING_MS)));
  for (const { id } of stuck) await reject(db, id, 'failed');

  for (;;) {
    const files = await storage.list('incoming', 1_000);
    const old = files.filter((file) => file.createdAt.getTime() < Date.now() - UPLOAD_MS);
    if (old.length === 0) return;
    await storage.remove(old.map((file) => file.key));
    if (old.length < files.length || files.length < 1_000) return;
  }
}
