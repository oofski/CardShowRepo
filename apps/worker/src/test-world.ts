import { businessConfig } from '@app/config';
import type { QueueName, QueueWorker } from '@app/db';
import { TEST_FOLDER } from '@app/domain';
import { createPaymentsOff, inFolder } from '@app/providers';

import { startWorker, type WorkerDependencies } from './worker.ts';

/** Somebody looks at the page and waits for these. */
const PRESSING = new Set<QueueName>(['photos.process', 'photos.white', 'listings.changed']);
/** Otherwise it would ask a database in which mostly nobody is about 12 times a second, day and night. */
const SECONDS_BETWEEN = 30;

type TestWorkerOptions = Pick<
  WorkerDependencies,
  'database' | 'logger' | 'reportError' | 'storage'
> & { appUrl: string };

/**
 * The jobs of the test world (D73), in the process of the real worker. It has no graders, no payments and nobody who writes
 * to phones, so nothing gets out of there.
 *
 * It never throws, and nobody has to wait for it: when it cannot start, it says so once and the real worker goes on.
 *
 * @param storage the real one. The folder is put in front here, so that nobody can forget it.
 */
export function startTestWorker(options: TestWorkerOptions): Pick<QueueWorker, 'stop'> {
  const { database, reportError, storage, appUrl } = options;
  const logger = options.logger.child({ world: 'testing' });
  const starting = startWorker({
    database,
    logger,
    reportError,
    storage: inFolder(storage, TEST_FOLDER),
    graders: [],
    notifiers: [],
    payments: createPaymentsOff({ appUrl, plans: businessConfig.plans }),
    testWorld: {
      applicationName: 'worker-testing',
      connections: 1,
      idleTimeoutMs: 5_000,
      secondsBetween: (queue) => (PRESSING.has(queue) ? 2 : SECONDS_BETWEEN),
    },
  }).catch((cause: unknown) => {
    logger.error(
      { err: cause },
      'The test world has no worker. Run the migration, then start again',
    );
    const problem = new Error('The test world has no worker', { cause });
    reportError(Object.assign(problem, { name: 'TestWorldAway' }), {});
    return undefined;
  });
  return {
    stop: async (timeoutMs) => {
      await (await starting)?.stop(timeoutMs);
    },
  };
}
