import type { QueueWorker } from '@app/db';

import type { MoneyJobDependencies } from './worker.ts';

/** provider.event. */
export async function registerProviderEvents(
  _worker: QueueWorker,
  _deps: MoneyJobDependencies,
): Promise<void> {}
