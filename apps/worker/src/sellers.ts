import type { QueueWorker } from '@app/db';

import type { MoneyJobDependencies } from './worker.ts';

/** sellers.sync and users.level. */
export async function registerSellerJobs(
  _worker: QueueWorker,
  _deps: MoneyJobDependencies,
): Promise<void> {}
