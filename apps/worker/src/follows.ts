import type { QueueWorker } from '@app/db';

import type { NewsJobDependencies } from './worker.ts';

/** follows.tell. */
export async function registerFollowJobs(
  _worker: QueueWorker,
  _deps: NewsJobDependencies,
): Promise<void> {}
