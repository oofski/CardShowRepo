import type { QueueWorker } from '@app/db';

import type { NewsJobDependencies } from './worker.ts';

/** bids.tell. */
export async function registerBidJobs(
  _worker: QueueWorker,
  _deps: NewsJobDependencies,
): Promise<void> {}
