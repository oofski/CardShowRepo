import { businessConfig, loadConfig } from '@app/config';
import { createPool, createReadinessCheck, createJobSender } from '@app/db';
import {
  createLogger,
  exitOnFatalError,
  exitOnSignal,
  initErrorReporting,
  reportError,
} from '@app/observability';
import {
  createNoPayments,
  createStubPayoutProvider,
  createSupabaseAuth,
  createSupabaseStorage,
} from '@app/providers';

import { buildApp } from './app.ts';

const config = loadConfig(process.env);
const isProduction = config.appEnv === 'production';
// Until Stripe is connected (M5) nobody can be paid out, and production must not pretend otherwise.
// Thrown before exitOnFatalError, which would leave out the message.
if (isProduction) throw new Error('Production has to wait for the payout provider (M5)');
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
const auth = createSupabaseAuth(config.auth);
const storage = createSupabaseStorage({
  ...config.storage,
  maxBytes: businessConfig.photos.uploadBytes,
});
const jobs = createJobSender(config.database, (code) => logger.error({ code }, 'queue error'));
const app = await buildApp({
  logger,
  reportError,
  isDatabaseReady: createReadinessCheck(pool),
  serveDocs: !isProduction,
  pool,
  auth,
  payouts: createStubPayoutProvider(),
  payments: createNoPayments(),
  storage,
  jobs,
});

await app.listen({ host: config.api.host, port: config.api.port });
exitOnSignal({
  logger,
  deadlineMs: 8_000,
  stop: async () => {
    await app.close(); // finishes the requests in progress
    await jobs.stop();
    await pool.end();
  },
});
logger.info('api ready'); // scripts/dev.mjs waits for this line

// Wrong settings at Supabase look like our users' mistakes, so look for them. Not a reason to stop.
for (const [name, provider] of Object.entries({ Auth: auth, Storage: storage })) {
  try {
    for (const problem of await provider.findProblems()) {
      logger.error({ problem }, `Supabase ${name} is not set up right`);
      reportError(new Error(`Supabase ${name}: ${problem}`));
    }
  } catch (error) {
    logger.warn({ err: error }, `could not check the settings of Supabase ${name}`);
  }
}
