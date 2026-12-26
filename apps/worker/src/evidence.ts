import type { QueueWorker } from '@app/db';

import type { MoneyJobDependencies } from './worker.ts';

/** evidence.process. */
export async function registerEvidenceJobs(
  _worker: QueueWorker,
  _deps: MoneyJobDependencies,
): Promise<void> {}
