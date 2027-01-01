import { setTimeout } from 'node:timers/promises';

import { businessConfig, type DatabaseConfig } from '@app/config';
import {
  createJobSender,
  createPool,
  createSchemaCheck,
  type JobSender,
  type QueueOptions,
  type QueueWorker,
  refusalOf,
  settleBids,
  settleDue,
  startQueueWorker,
  withTransaction,
} from '@app/db';
import { calm, type ErrorContext, type Logger } from '@app/observability';
import type { PaymentDependencies } from '@app/payments';
import type { GraderProvider, Notifier, PaymentProvider, PhotoStorage } from '@app/providers';
import type { Pool } from 'pg';

import { registerBidJobs } from './bids.ts';
import { checkCerts, findRefusal } from './certs.ts';
import { registerCountJobs } from './counts.ts';
import { registerEvidenceJobs } from './evidence.ts';
import { registerFollowJobs } from './follows.ts';
import { registerNewsJobs } from './news.ts';
import { registerPaymentJobs } from './payments.ts';
import { createCutFinder } from './photos/cuts.ts';
import { cleanPhotos, processPhoto, removePhotos } from './photos/process.ts';
import { makeWhite } from './photos/white.ts';
import { registerProviderCheck } from './provider-check.ts';
import { registerProviderEvents } from './provider-events.ts';
import { registerReportJobs } from './reports.ts';
import { registerSaleClock } from './sales.ts';
import { registerSellerJobs } from './sellers.ts';
import { registerWantJobs } from './wants.ts';

export interface WorkerDependencies {
  database: DatabaseConfig;
  logger: Logger;
  reportError: (error: unknown, context: ErrorContext) => void;
  graders: readonly GraderProvider[];
  storage: PhotoStorage;
  payments: PaymentProvider;
  /** What reaches people while the app is closed. Without any the news stays in the app. */
  notifiers: readonly Notifier[];
  /** Only for tests. */
  tryAgainMs?: number;
  /**
   * Only for the test world (D73), see test-world.ts. What a job reports by itself is for a person, and there nobody has
   * to look at anything. So it goes nowhere then. A job that fails is reported all the same.
   */
  testWorld?: QueueOptions & { applicationName: string; idleTimeoutMs: number };
}

/** For the jobs about bids, wants, follows, news and reports. */
export interface NewsJobDependencies extends Pick<WorkerDependencies, 'notifiers' | 'reportError'> {
  pool: Pool;
  jobs: JobSender;
}

/** For the jobs that end up at the payment provider. */
export interface MoneyJobDependencies extends PaymentDependencies {
  storage: PhotoStorage;
  logger: Pick<Logger, 'warn'>;
}

/** Jobs mostly wait for something else. The API needs the connections more, and a small database has few. */
const MOST_CONNECTIONS = 5;

/** After five wrong passwords in five minutes the pooler of Supabase lets nobody in, so this stays below that. */
const TRY_AGAIN_MS = 90_000;

/** Connects to the queues and registers every job. */
export async function startWorker(deps: WorkerDependencies): Promise<Pick<QueueWorker, 'stop'>> {
  const { logger, graders, storage, testWorld } = deps;
  const { graderAnswersKept, certLookupsPerDay } = businessConfig;
  const refusal = findRefusal(graders, graderAnswersKept);
  if (refusal !== undefined) {
    logger.error(refusal.message); // as below, the message of the error is not in the log when deployed
    throw refusal;
  }
  const poolMax = Math.min(deps.database.poolMax, MOST_CONNECTIONS);
  const pool = createPool(
    { ...deps.database, poolMax },
    {
      applicationName: 'worker',
      ...testWorld,
      onConnectionError: (code) => logger.warn({ code }, 'database connection lost'),
    },
  );
  // Its connection also asks where it is (DatabaseConfig.mustBe), before the queues have some of their own.
  if (!(await onceLetIn(createSchemaCheck(pool), deps))) {
    await pool.end();
    const problem = 'The database is older than this version. Run the migration first';
    logger.error(problem); // the message of an error is not in the log when deployed
    throw Object.assign(new Error(problem), { name: 'DatabaseTooOld', code: 'migration_missing' });
  }

  // Only here. What a job reports itself, such as money, is reported once and never again, so none may be lost.
  const reportFailure = calm(deps.reportError);
  const worker = await startQueueWorker(
    deps.database,
    {
      onQueueError: (code) => logger.error({ code }, 'queue error'),
      onQueueWarning: (type) => logger.warn({ type }, 'queue warning'),
      onJobError: (error, context) => {
        logger.error({ err: error, ...context }, 'job failed');
        reportFailure(error, context);
      },
    },
    testWorld,
  );

  // GET /status looks when the last one was done, and says so when the worker is gone.
  await worker.handle('system.heartbeat', async () => {
    logger.info('heartbeat');
  });
  await worker.schedule('system.heartbeat', '* * * * *');

  await worker.handle('certs.check', (_payload, signal) =>
    checkCerts(pool, graders, graderAnswersKept, certLookupsPerDay, signal),
  );
  await worker.schedule('certs.check', '*/15 * * * *');

  await worker.handle('deals.expire', (_payload, signal) => expireDeals(pool, signal));
  await worker.schedule('deals.expire', '* * * * *');

  const jobs = createJobSender(
    deps.database,
    (code) => logger.error({ code }, 'queue error'),
    testWorld,
  );
  // The front and the back of a slab together. run.ts opens no more than two photos at once, whatever the job is.
  await worker.handle(
    'photos.process',
    ({ photoId }, signal) => processPhoto({ pool, storage, jobs }, photoId, signal),
    2,
  );
  await worker.handle('photos.white', ({ photoId }, signal) =>
    makeWhite({ pool, storage }, photoId, signal),
  );
  await worker.handle('photos.remove', ({ photoIds }) => removePhotos(storage, photoIds));
  await worker.handle('photos.clean', () => cleanPhotos({ pool, storage }));
  await worker.schedule('photos.clean', '*/5 * * * *');
  const findCuts = createCutFinder({ pool, storage });
  await worker.handle('photos.cut', (_payload, signal) => findCuts(signal));
  await worker.schedule('photos.cut', '*/5 * * * *');

  const { payments } = deps;
  const reportError = testWorld === undefined ? deps.reportError : () => {};
  const money = { pool, jobs, storage, payments, reportError, logger };
  await registerPaymentJobs(worker, money);
  await registerSaleClock(worker, money);
  await registerEvidenceJobs(worker, money);
  await registerSellerJobs(worker, money);
  await registerProviderEvents(worker, money);
  await registerProviderCheck(worker, money);

  const news = { pool, jobs, notifiers: deps.notifiers, reportError };
  await registerBidJobs(worker, news);
  await registerWantJobs(worker, news);
  await registerFollowJobs(worker, news);
  await registerCountJobs(worker, news);
  await registerNewsJobs(worker, news);
  await registerReportJobs(worker, news);

  return {
    stop: async (timeoutMs) => {
      await worker.stop(timeoutMs);
      await jobs.stop();
      await pool.end();
    },
  };
}

/**
 * Waits while the database refuses our password. A new project has none for us until somebody presses the button
 * (docs/RENDER.md). When we ended instead, the host would start us again and again, and lock out the button too.
 */
async function onceLetIn(
  ask: () => Promise<boolean>,
  { logger, reportError, tryAgainMs = TRY_AGAIN_MS }: WorkerDependencies,
): Promise<boolean> {
  for (let isFirst = true; ; isFirst = false) {
    try {
      return await ask();
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal !== 'password' && refusal !== 'locked') throw error;
      logger.error({ err: error }, 'the database does not let the worker in, it tries again');
      if (isFirst) reportError(error, {});
    }
    await setTimeout(tryAgainMs);
  }
}

/**
 * Writes down which offers, holds and bids are over. Only for order in the tables: whoever reads or changes one asks
 * the clock, so nothing goes wrong when this is late. Each batch is a transaction, so no item is locked for long.
 */
export async function expireDeals(pool: Pool, signal: AbortSignal): Promise<void> {
  for (const settle of [settleDue, settleBids]) {
    while (!signal.aborted && (await withTransaction(pool, (tx) => settle(tx, 500))) > 0);
  }
}
