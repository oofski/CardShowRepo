import {
  createJobSender,
  createPool,
  type JobPayloads,
  type JobSender,
  type QueueName,
  type QueueWorker,
} from '@app/db';
import type { Notifier } from '@app/providers';
import type { Pool } from 'pg';

import type { TestApi } from '../apps/api/test/test-api.ts';
import { registerBidJobs } from '../apps/worker/src/bids.ts';
import { registerCountJobs } from '../apps/worker/src/counts.ts';
import { registerEvidenceJobs } from '../apps/worker/src/evidence.ts';
import { registerFollowJobs } from '../apps/worker/src/follows.ts';
import { registerNewsJobs } from '../apps/worker/src/news.ts';
import { registerPaymentJobs } from '../apps/worker/src/payments.ts';
import { registerProviderEvents } from '../apps/worker/src/provider-events.ts';
import { registerReportJobs } from '../apps/worker/src/reports.ts';
import { registerSaleClock } from '../apps/worker/src/sales.ts';
import { registerSellerJobs } from '../apps/worker/src/sellers.ts';
import { registerWantJobs } from '../apps/worker/src/wants.ts';
import { expireDeals } from '../apps/worker/src/worker.ts';

type Run = (payload: never, signal: AbortSignal) => Promise<void>;

export interface QuickWorker {
  pool: Pool;
  jobs: JobSender;
  /** Does one job now. */
  run: <N extends QueueName>(queue: N, payload: JobPayloads[N]) => Promise<void>;
  /** Does what waits in the queues, and what follows from it. */
  runAll: () => Promise<void>;
  stop: () => Promise<void>;
}

/**
 * The real jobs of the worker on the database of the API. The real queues look for work every two seconds, which
 * makes a test with a hundred steps take minutes. This one does it at once, one job after the other.
 */
export async function startQuickWorker(
  api: TestApi,
  notifiers: readonly Notifier[] = [],
  poolMax = 5,
): Promise<QuickWorker> {
  const { config } = api.database;
  const options = { applicationName: 'quick worker', onConnectionError: () => {} };
  const pool = createPool({ ...config, poolMax }, options);
  const jobs = createJobSender(config, () => {});
  const { signal } = new AbortController();
  const runs = new Map<string, Run>();
  const worker: QueueWorker = {
    handle: async (queue, run) => void runs.set(queue, run),
    schedule: async () => {},
    stop: async () => {},
  };
  const deps = { pool, jobs, notifiers, reportError: api.reportError };
  const logger = { warn: () => {} };
  const money = { ...deps, logger, storage: api.photoStorage, payments: api.payments.provider };
  await registerPaymentJobs(worker, money);
  await registerSaleClock(worker, money);
  await registerEvidenceJobs(worker, money);
  await registerSellerJobs(worker, money);
  await registerProviderEvents(worker, money);
  await registerBidJobs(worker, deps);
  await registerWantJobs(worker, deps);
  await registerFollowJobs(worker, deps);
  await registerCountJobs(worker, deps);
  await registerNewsJobs(worker, deps);
  await registerReportJobs(worker, deps);
  await worker.handle('deals.expire', (_payload, stopped) => expireDeals(pool, stopped));

  const run = async (queue: string, payload: unknown) => {
    const work = runs.get(queue);
    if (work === undefined) throw new Error(`Nobody does ${queue}`);
    await work(payload as never, signal); // the payload is the one of its queue
  };
  return {
    pool,
    jobs,
    run,
    async runAll() {
      for (;;) {
        const { rows } = await pool.query<{ id: string; name: string; data: unknown }>(
          `update pgboss.job set state = 'active' where id = (
             select id from pgboss.job where state in ('created', 'retry') order by created_on limit 1
           ) returning id, name, data`,
        );
        const [job] = rows;
        if (job === undefined) return;
        await run(job.name, job.data);
        await pool.query(`update pgboss.job set state = 'completed' where id = $1`, [job.id]);
      }
    },
    async stop() {
      await jobs.stop();
      await pool.end();
    },
  };
}
