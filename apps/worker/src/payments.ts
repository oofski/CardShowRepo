import type { QueueWorker } from '@app/db';

import type { MoneyJobDependencies } from './worker.ts';

/** payments.step and payments.check. */
export async function registerPaymentJobs(
  _worker: QueueWorker,
  _deps: MoneyJobDependencies,
): Promise<void> {}
