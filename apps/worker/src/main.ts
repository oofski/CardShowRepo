import { businessConfig, loadConfig } from '@app/config';
import {
  createLogger,
  exitOnFatalError,
  exitOnSignal,
  initErrorReporting,
  reportError,
} from '@app/observability';
import { createNoPayments, createSupabaseStorage } from '@app/providers';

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

const worker = await startWorker({
  database: config.database,
  logger,
  reportError,
  storage: createSupabaseStorage({
    ...config.storage,
    maxBytes: businessConfig.photos.uploadBytes,
  }),
  graders: [], // none has allowed it yet (question Q3)
  payments: createNoPayments(),
});
exitOnSignal({ logger, deadlineMs: 8_000, stop: () => worker.stop(6_000) });
logger.info('worker ready'); // scripts/dev.mjs waits for this line
