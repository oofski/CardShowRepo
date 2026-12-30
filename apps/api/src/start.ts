import { type AppConfig, businessConfig } from '@app/config';
import {
  createJobSender,
  createPool,
  createReadinessCheck,
  findDatabaseProblems,
  type PoolOptions,
  withReserve,
} from '@app/db';
import type { ErrorContext, Logger } from '@app/observability';
import {
  createSupabaseAuth,
  createSupabaseStorage,
  type GraderProvider,
  type PaymentProvider,
  publicPushKey,
} from '@app/providers';

import { buildApp } from './app.ts';
import { openTestWorld } from './test-world/world.ts';

export interface Surroundings {
  logger: Logger;
  reportError: (error: unknown, context?: ErrorContext) => void;
  payments: PaymentProvider;
  graders?: readonly GraderProvider[];
}

/** Runs the API until stop() is called. What belongs to the whole process, such as its signals, is in main.ts. */
export async function startApi(
  config: AppConfig,
  { logger, reportError, payments, graders = [] }: Surroundings,
): Promise<{ stop: () => Promise<void> }> {
  const options: PoolOptions = {
    applicationName: 'api',
    onConnectionError: (code) => logger.warn({ code }, 'database connection lost'),
  };
  const pool = createPool(config.database, options);
  // One that no request can take. Otherwise a lock that all of them wait for looks like a database that is away, and
  // the host sends nobody here any more.
  const ownPool = createPool({ ...config.database, poolMax: 1 }, options);
  const healthPool = withReserve(ownPool, pool);
  const auth = createSupabaseAuth(config.auth);
  const storage = createSupabaseStorage({
    ...config.storage,
    maxBytes: businessConfig.photos.uploadBytes,
  });
  const testWorld =
    config.testWorld &&
    openTestWorld({
      database: config.testWorld.database,
      storage,
      appUrl: config.appUrl,
      logger,
      reportError,
    });
  const { pushPrivateKey } = config;
  const jobs = createJobSender(config.database, (code) => logger.error({ code }, 'queue error'));
  const app = await buildApp({
    logger,
    reportError,
    isDatabaseReady: createReadinessCheck(healthPool),
    serveDocs: config.appEnv !== 'production',
    pool,
    healthPool,
    auth,
    payments,
    graders,
    storage,
    jobs,
    pushKey: pushPrivateKey === undefined ? undefined : publicPushKey(pushPrivateKey),
    adminsNeedSecondFactor: config.adminsNeedSecondFactor,
    teamEmailDomain: config.teamEmailDomain,
    limits: businessConfig.limits,
    clientAddress: config.clientAddress,
    isLocal: config.isLocal,
    appOrigin: new URL(config.appUrl).origin,
    testWorld,
  });
  await app.listen({ host: config.api.host, port: config.api.port });

  let isStopping = false;
  /** Wrong settings there look like our users' mistakes, so look for them. Not a reason to stop. */
  async function checkSettings(): Promise<void> {
    const checks: Record<string, () => Promise<string[]>> = {
      'Supabase Auth': () => auth.findProblems(),
      'Supabase Storage': () => storage.findProblems(),
      ...(payments.canAsk && { Stripe: () => payments.findProblems() }),
      // On a developer's machine the app signs in as the owner of the tables.
      ...(!config.isLocal && { 'The database': () => findDatabaseProblems(pool) }),
    };
    for (const [name, findProblems] of Object.entries(checks)) {
      if (isStopping) return;
      try {
        for (const problem of await findProblems()) {
          logger.error({ problem }, `${name} is not set up right`);
          reportError(new Error(`${name}: ${problem}`));
        }
      } catch (error) {
        logger.warn({ err: error }, `could not check the settings of ${name}`);
      }
    }
  }
  checkSettings().catch((error: unknown) => {
    logger.error({ err: error }, 'could not check the settings');
  });

  return {
    stop: async () => {
      isStopping = true;
      await app.close(); // finishes the requests in progress
      await jobs.stop();
      await Promise.all([pool.end(), ownPool.end(), testWorld?.stop()]);
    },
  };
}
