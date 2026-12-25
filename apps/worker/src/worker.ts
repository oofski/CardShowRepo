import { businessConfig, type DatabaseConfig } from '@app/config';
import { createPool, type QueueWorker, startQueueWorker } from '@app/db';
import type { ErrorContext, Logger } from '@app/observability';
import type { GraderProvider } from '@app/providers';

import { checkCerts } from './certs.ts';

export interface WorkerDependencies {
  database: DatabaseConfig;
  logger: Logger;
  reportError: (error: unknown, context: ErrorContext) => void;
  graders: readonly GraderProvider[];
}

/** Connects to the queues and registers every job. */
export async function startWorker(deps: WorkerDependencies): Promise<Pick<QueueWorker, 'stop'>> {
  const { logger, graders } = deps;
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

  return {
    stop: async (timeoutMs) => {
      await worker.stop(timeoutMs);
      await pool.end();
    },
  };
}
