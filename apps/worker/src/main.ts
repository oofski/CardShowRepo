import { businessConfig, loadConfig, refuseProduction } from '@app/config';
import {
  createLogger,
  exitOnFatalError,
  exitOnSignal,
  initErrorReporting,
  reportError,
} from '@app/observability';
import { createStripePayments, createSupabaseStorage } from '@app/providers';

import { startWorker } from './worker.ts';

const config = loadConfig(process.env);
refuseProduction(config);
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

const worker = await startWorker({
  database: config.database,
  logger,
  reportError,
  storage: createSupabaseStorage({
    ...config.storage,
    maxBytes: businessConfig.photos.uploadBytes,
  }),
  graders: [], // none has allowed it yet (question Q3)
  notifiers: [], // none has been chosen yet (question Q41)
  payments: createStripePayments({
    ...config.stripe,
    appUrl: config.appUrl,
    plans: businessConfig.plans,
    timeoutMs: 20_000,
    retries: 2,
  }),
});
exitOnSignal({ logger, deadlineMs: 8_000, stop: () => worker.stop(6_000) });
logger.info('worker ready'); // scripts/dev.mjs waits for this line
