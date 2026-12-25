import type { DatabaseConfig } from '@app/config';
import { type QueueWorker, startQueueWorker } from '@app/db';
import type { ErrorContext, Logger } from '@app/observability';

export interface WorkerDependencies {
  database: DatabaseConfig;
  logger: Logger;
  reportError: (error: unknown, context: ErrorContext) => void;
}

/** Connects to the queues and registers every job. */
export async function startWorker(deps: WorkerDependencies): Promise<QueueWorker> {
  const { logger } = deps;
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
  return worker;
}
