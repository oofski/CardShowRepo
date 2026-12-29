import { businessConfig, loadConfig } from '@app/config';
import {
  createLogger,
  exitOnFatalError,
  exitOnSignal,
  initErrorReporting,
  reportError,
} from '@app/observability';
import { createStripePayments } from '@app/providers';

import { startApi } from './start.ts';

const config = loadConfig(process.env);
const logger = createLogger({
  service: 'api',
  level: config.logLevel,
  rawErrorMessages: config.isLocal,
});
initErrorReporting({
  dsn: config.sentryDsn,
  service: 'api',
  environment: config.appEnv,
  release: config.release,
});
exitOnFatalError(logger);

const payments = createStripePayments({
  ...config.stripe,
  isOn: config.payments.isOn,
  appUrl: config.appUrl,
  plans: businessConfig.plans,
  timeoutMs: 8_000,
  retries: 1,
});
const { stop } = await startApi(config, {
  logger,
  reportError,
  payments,
  graders: [], // PSA has not said yet that we may ask it (Q3)
});
exitOnSignal({ logger, deadlineMs: 8_000, stop });
logger.info('api ready'); // scripts/dev.mjs waits for this line
