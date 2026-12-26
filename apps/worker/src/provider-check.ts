import type { QueueWorker } from '@app/db';

import type { MoneyJobDependencies } from './worker.ts';

/** provider.check. */
export async function registerProviderCheck(
  _worker: QueueWorker,
  _deps: MoneyJobDependencies,
): Promise<void> {}
