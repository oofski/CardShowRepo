import { businessConfig, type DatabaseConfig } from '@app/config';
import {
  createJobSender,
  createPool,
  type QueueWorker,
  settleDue,
  startQueueWorker,
  withTransaction,
} from '@app/db';
import type { ErrorContext, Logger } from '@app/observability';
import type { GraderProvider, PhotoStorage } from '@app/providers';
import type { Pool } from 'pg';

import { checkCerts } from './certs.ts';
import { cleanPhotos, processPhoto, removePhotos } from './photos/process.ts';

export interface WorkerDependencies {
  database: DatabaseConfig;
  logger: Logger;
  reportError: (error: unknown, context: ErrorContext) => void;
  graders: readonly GraderProvider[];
  storage: PhotoStorage;
}

/** Connects to the queues and registers every job. */
export async function startWorker(deps: WorkerDependencies): Promise<Pick<QueueWorker, 'stop'>> {
  const { logger, graders, storage } = deps;
  const worker = await startQueueWorker(deps.database, {
    onQueueError: (code) => logger.error({ code }, 'queue error'),
    onQueueWarning: (type) => logger.warn({ type }, 'queue warning'),
    onJobError: (error, context) => {
      logger.error({ err: error, ...context }, 'job failed');
      deps.reportError(error, context);
    },
  });

  // Shows in the logs that schedules fire and jobs run, before any real job depends on it.
  await worker.handle('system.heartbeat', async () => {
    logger.info('heartbeat');
  });
  await worker.schedule('system.heartbeat', '*/5 * * * *');

  const pool = createPool(deps.database, {
    applicationName: 'worker',
    onConnectionError: (code) => logger.warn({ code }, 'database connection lost'),
  });
  await worker.handle('certs.check', (_payload, signal) =>
    checkCerts(pool, graders, businessConfig.certLookupsPerDay, signal),
  );
  await worker.schedule('certs.check', '*/15 * * * *');

  await worker.handle('deals.expire', (_payload, signal) => expireDeals(pool, signal));
  await worker.schedule('deals.expire', '* * * * *');

  const jobs = createJobSender(deps.database, (code) => logger.error({ code }, 'queue error'));
  // The front and the back of a slab together. Each takes up to about 600 MB of memory.
  await worker.handle(
    'photos.process',
    ({ photoId }, signal) => processPhoto({ pool, storage, jobs }, photoId, signal),
    2,
  );
  await worker.handle('photos.remove', ({ photoIds }) => removePhotos(storage, photoIds));
  await worker.handle('photos.clean', () => cleanPhotos({ pool, storage }));
  await worker.schedule('photos.clean', '*/5 * * * *');

  return {
    stop: async (timeoutMs) => {
      await worker.stop(timeoutMs);
      await jobs.stop();
      await pool.end();
    },
  };
}

/**
 * Writes down which offers and holds are over. Only for order in the tables: whoever reads or changes one asks
 * the clock, so nothing goes wrong when this is late. Each batch is a transaction, so no item is locked for long.
 */
export async function expireDeals(pool: Pool, signal: AbortSignal): Promise<void> {
  while (!signal.aborted && (await withTransaction(pool, (tx) => settleDue(tx, 500))) > 0);
}
