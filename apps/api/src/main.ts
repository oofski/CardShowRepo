import { loadConfig } from '@app/config';
import { createPool, createReadinessCheck } from '@app/db';
import {
  createLogger,
  exitOnFatalError,
  exitOnSignal,
  initErrorReporting,
  reportError,
} from '@app/observability';

import { buildApp } from './app.ts';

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

const pool = createPool(config.database, {
  applicationName: 'api',
  onConnectionError: (code) => logger.warn({ code }, 'database connection lost'),
});
const app = await buildApp({
  logger,
  reportError,
  isDatabaseReady: createReadinessCheck(pool),
  serveDocs: config.appEnv !== 'production',
});

await app.listen({ host: config.api.host, port: config.api.port });
exitOnSignal({
  logger,
  deadlineMs: 8_000,
  stop: async () => {
    await app.close(); // finishes the requests in progress
    await pool.end();
  },
});
logger.info('api ready'); // scripts/dev.mjs waits for this line
