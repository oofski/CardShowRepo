import type { QueueWorker } from '@app/db';

import type { NewsJobDependencies } from './worker.ts';

/** listings.changed. */
export async function registerWantJobs(
  worker: QueueWorker,
  _deps: NewsJobDependencies,
): Promise<void> {
  await worker.handle('listings.changed', async () => {});
}
