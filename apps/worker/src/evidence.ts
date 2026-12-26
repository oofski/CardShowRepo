import { createDatabase, disputeEvidence, type QueueWorker } from '@app/db';
import { photoKeys, uploadKey } from '@app/domain';
import { and, eq } from 'drizzle-orm';

import { BadPhotoError } from './photos/decode.ts';
import {
  type Made,
  makePicturesOf,
  type PhotoDependencies,
  storePictures,
} from './photos/process.ts';
import type { MoneyJobDependencies } from './worker.ts';

/** evidence.process. */
export async function registerEvidenceJobs(
  worker: QueueWorker,
  deps: MoneyJobDependencies,
): Promise<void> {
  await worker.handle('evidence.process', ({ evidenceId }, signal) =>
    processEvidence(deps, evidenceId, signal),
  );
}

/**
 * Checks a photo for a dispute and makes its pictures. They are new files, so nothing else in the upload
 * survives, such as where it was taken. It is never a studio picture: that would hide a damaged slab. The job
 * can run twice.
 */
export async function processEvidence(
  { pool, storage }: Omit<PhotoDependencies, 'jobs'>,
  evidenceId: string,
  signal: AbortSignal,
): Promise<void> {
  const db = createDatabase(pool);
  const isWaiting = and(
    eq(disputeEvidence.id, evidenceId),
    eq(disputeEvidence.status, 'processing'),
  );
  if ((await db.$count(disputeEvidence, isWaiting)) === 0) return;

  let made: Made;
  try {
    made = await makePicturesOf(storage, uploadKey(evidenceId), null, signal);
  } catch (error) {
    if (!(error instanceof BadPhotoError)) throw error;
    const { problem } = error;
    await db.update(disputeEvidence).set({ status: 'rejected', problem }).where(isWaiting);
    await storage.remove([uploadKey(evidenceId)]);
    return;
  }
  await storePictures(storage, photoKeys(evidenceId, 1), made);
  await db.update(disputeEvidence).set({ status: 'ready' }).where(isWaiting);
  await storage.remove([uploadKey(evidenceId)]);
}
