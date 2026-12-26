import type { QueueWorker } from '@app/db';

import type { MoneyJobDependencies } from './worker.ts';

/** sales.advance. */
export async function registerSaleClock(
  _worker: QueueWorker,
  _deps: MoneyJobDependencies,
): Promise<void> {}
