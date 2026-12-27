import { createDatabase, hasNoJob, moneyMoves, type QueueWorker, withTransaction } from '@app/db';
import { stepSale } from '@app/payments';
import { and, inArray, sql } from 'drizzle-orm';

import { asFarAsPossible } from './without-key.ts';
import type { MoneyJobDependencies } from './worker.ts';

/** payments.step and payments.check. */
export async function registerPaymentJobs(
  worker: QueueWorker,
  deps: MoneyJobDependencies,
): Promise<void> {
  // It mostly waits for the payment provider, so several can wait at the same time.
  await worker.handle(
    'payments.step',
    ({ saleId }) => asFarAsPossible(deps, stepSale(deps, saleId)),
    5,
  );
  await worker.handle('payments.check', () => checkPayments(deps));
  await worker.schedule('payments.check', '*/10 * * * *');
}

/** More of them wait for the next run, so that one run never takes long. */
const MOST_AT_ONCE = 500;

/**
 * Looks again at money that has not moved for ten minutes: a webhook never came, a job has given up, or a seller
 * cannot be paid yet. In a random order, so that those who wait for months hold up nobody.
 */
export async function checkPayments({ pool, jobs }: MoneyJobDependencies): Promise<void> {
  const isStuck = and(
    inArray(moneyMoves.status, ['waiting', 'sending']),
    sql`${moneyMoves.updatedAt} <= now() - interval '10 minutes'`,
    hasNoJob('payments.step', 'saleId', moneyMoves.saleId),
  );
  const stuck = await createDatabase(pool)
    .select({ saleId: moneyMoves.saleId })
    .from(moneyMoves)
    .where(isStuck)
    .groupBy(moneyMoves.saleId)
    .orderBy(sql`random()`)
    .limit(MOST_AT_ONCE);
  await withTransaction(pool, async (tx) => {
    for (const { saleId } of stuck) await jobs.send(tx, 'payments.step', { saleId });
  });
}
