import type { QueueWorker } from '@app/db';

import type { NewsJobDependencies } from './worker.ts';

/** reports.find. */
export async function registerReportJobs(
  _worker: QueueWorker,
  _deps: NewsJobDependencies,
): Promise<void> {}
