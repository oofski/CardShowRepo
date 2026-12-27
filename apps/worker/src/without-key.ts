import { PaymentsOffError } from '@app/providers';

import type { MoneyJobDependencies } from './worker.ts';

/**
 * Without a key a job goes as far as it can without the payment provider, and is done then: nobody would answer the
 * next try either. What waits stays in our tables, where the alarm of the day counts it. Once there is a key,
 * payments.check and provider.check find it again.
 */
export async function asFarAsPossible(
  { logger }: Pick<MoneyJobDependencies, 'logger'>,
  work: Promise<void>,
): Promise<void> {
  try {
    await work;
  } catch (error) {
    if (!(error instanceof PaymentsOffError)) throw error;
    logger.warn('no key for the payment provider, so something waits');
  }
}
