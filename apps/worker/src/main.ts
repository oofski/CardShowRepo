import { businessConfig, loadConfig } from '@app/config';
import {
  createLogger,
  exitOnFatalError,
  exitOnSignal,
  initErrorReporting,
  reportError,
} from '@app/observability';
import { createPush, createStripePayments, createSupabaseStorage } from '@app/providers';

import { checkLock } from './photos/lock.ts';
import { startTestWorker } from './test-world.ts';
import { startWorker } from './worker.ts';

const config = loadConfig(process.env);
const logger = createLogger({
  service: 'worker',
  level: config.logLevel,
  rawErrorMessages: config.isLocal,
});
initErrorReporting({
  dsn: config.sentryDsn,
  service: 'worker',
  environment: config.appEnv,
  release: config.release,
});
exitOnFatalError(logger);

const { appUrl, pushPrivateKey: privateKey } = config;
if (privateKey === undefined) logger.info('no key for push, so news stays in the app');

await checkLock({ logger, reportError }); // before the first photo
const storage = createSupabaseStorage({
  ...config.storage,
  maxBytes: businessConfig.photos.uploadBytes,
});
const worker = await startWorker({
  database: config.database,
  logger,
  reportError,
  storage,
  graders: [], // none has allowed it yet (question Q3)
  notifiers: privateKey === undefined ? [] : [createPush({ privateKey, appUrl, timeoutMs: 5_000 })],
  payments: createStripePayments({
    ...config.stripe,
    isOn: config.payments.isOn,
    appUrl,
    plans: businessConfig.plans,
    timeoutMs: 20_000,
    retries: 2,
  }),
});
// After the real one, which does not wait for it.
const testWorker =
  config.testWorld &&
  startTestWorker({ database: config.testWorld.database, logger, reportError, storage, appUrl });
exitOnSignal({
  logger,
  deadlineMs: 8_000,
  stop: async () => {
    await Promise.all([worker.stop(6_000), testWorker?.stop(6_000)]);
  },
});
logger.info('worker ready'); // scripts/dev.mjs waits for this line
