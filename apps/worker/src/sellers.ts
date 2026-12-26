import { type QueueWorker, updateVerificationLevel, withTransaction } from '@app/db';
import { syncPayouts, syncPlan } from '@app/payments';

import type { MoneyJobDependencies } from './worker.ts';

/** sellers.sync and users.level. */
export async function registerSellerJobs(
  worker: QueueWorker,
  deps: MoneyJobDependencies,
): Promise<void> {
  await worker.handle(
    'sellers.sync',
    ({ sellerId, what }) => (what === 'plan' ? syncPlan : syncPayouts)(deps, sellerId),
    5,
  );
  await worker.handle('users.level', async ({ userId }) => {
    await withTransaction(deps.pool, (tx) => updateVerificationLevel(tx, userId, null));
  });
}
