import { addresses, createJobSender, createPool, type PoolOptions, users } from '@app/db';
import { type PaymentDependencies, stepSale } from '@app/payments';
import { ProviderUnavailableError } from '@app/providers';
import type { FakeCard } from '@app/providers/testing';
import { and, eq, isNull } from 'drizzle-orm';

import type { Person, TestApi } from './test-api.ts';

/** Gives someone what they need to buy online, an address and a saved card, and returns the card. */
export async function giveCard(
  api: TestApi,
  person: Person,
  card: FakeCard = 'works',
): Promise<string> {
  const { db, payments } = api;
  const { customerRef } = await payments.provider.createCustomer({ userId: person.id });
  await db.update(users).set({ providerCustomerId: customerRef }).where(eq(users.id, person.id));
  const present = and(eq(addresses.userId, person.id), isNull(addresses.replacedAt));
  if ((await db.$count(addresses, present)) === 0) await api.addAddress(person.id);
  return payments.addCard(customerRef, card);
}

export interface Steps {
  /** What the worker does with the job of a sale. */
  step: (saleId: string) => Promise<void>;
  /**
   * Takes a job from the queue and does it. One that got no answer goes back, unless it was its last try.
   * false = there is no job.
   *
   * @param times at once, as after a worker that hangs
   */
  work: (how?: { times?: number; isLastTry?: boolean }) => Promise<boolean>;
  /** How many jobs are not done. */
  countJobs: () => Promise<number>;
  /** What went wrong in work(), except an answer that was lost. */
  failures: unknown[];
  deps: PaymentDependencies;
  close: () => Promise<void>;
}

/** The money jobs of the worker on the database of the API, with a pool of their own. */
export function createSteps(
  api: TestApi,
  poolMax = 5,
  waits: Pick<PoolOptions, 'lockTimeoutMs'> = {},
): Steps {
  const { config } = api.database;
  const options = { applicationName: 'steps', onConnectionError: () => {}, ...waits };
  const pool = createPool({ ...config, poolMax }, options);
  const jobs = createJobSender(config, () => {});
  const { provider: payments } = api.payments;
  const deps = { pool, jobs, payments, reportError: api.reportError };
  const failures: unknown[] = [];
  return {
    deps,
    failures,
    step: (saleId) => stepSale(deps, saleId),
    async work({ times = 1, isLastTry = false } = {}) {
      const { rows } = await pool.query<{ id: string; data: { saleId: string } }>(
        `update pgboss.job set state = 'active' where name = 'payments.step' and id = (
           select id from pgboss.job where name = 'payments.step' and state in ('created', 'retry')
           order by random() limit 1 for update skip locked
         ) returning id, data`,
      );
      const [job] = rows;
      if (job === undefined) return false;
      const steps = Array.from({ length: times }, () => stepSale(deps, job.data.saleId));
      let state = 'completed';
      for (const result of await Promise.allSettled(steps)) {
        if (result.status === 'fulfilled') continue;
        if (!(result.reason instanceof ProviderUnavailableError)) failures.push(result.reason);
        else state = isLastTry ? 'failed' : 'retry';
      }
      await pool.query(`update pgboss.job set state = $2 where id = $1`, [job.id, state]);
      return true;
    },
    async countJobs() {
      const isOpen = `name = 'payments.step' and state in ('created', 'retry', 'active')`;
      return (await pool.query(`select from pgboss.job where ${isOpen}`)).rows.length;
    },
    close: async () => {
      await jobs.stop();
      await pool.end();
    },
  };
}
