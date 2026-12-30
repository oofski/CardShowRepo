import { countPeople, type QueueWorker, withTransaction } from '@app/db';

import type { NewsJobDependencies } from './worker.ts';

/**
 * people.count, at the full hour like the bids, so that all public numbers change at the same moment. When it has failed the
 * numbers of the hour before stay. How many people watch an item changes only with the first run of a day.
 */
export async function registerCountJobs(
  worker: QueueWorker,
  { pool }: Pick<NewsJobDependencies, 'pool'>,
): Promise<void> {
  await worker.handle('people.count', () => withTransaction(pool, (tx) => countPeople(tx)));
  await worker.schedule('people.count', '0 * * * *');
}
