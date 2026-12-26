import type { QueueWorker } from '@app/db';

import type { NewsJobDependencies } from './worker.ts';

/** listings.changed. */
export async function registerWantJobs(
  _worker: QueueWorker,
  _deps: NewsJobDependencies,
): Promise<void> {}
