import type { QueueWorker } from '@app/db';

import type { NewsJobDependencies } from './worker.ts';

/** news.send and news.clean. */
export async function registerNewsJobs(
  _worker: QueueWorker,
  _deps: NewsJobDependencies,
): Promise<void> {}
