import { businessConfig, type DatabaseConfig } from '@app/config';
import { createJobSender, createPool, isDatabaseMissing, type JobSender } from '@app/db';
import { TEST_FOLDER } from '@app/domain';
import {
  createPaymentsOff,
  inFolder,
  type PaymentProvider,
  type PhotoStorage,
  ProviderUnavailableError,
} from '@app/providers';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'pg';

import { createFiller, type Filler } from './filler.ts';

/** What the routes get in the test world (D73). Nothing in here leads to anybody real. */
export interface TestTools {
  /** Of a database of its own, and of no other one: see DatabaseConfig.mustBe. */
  pool: Pool;
  /** A folder of the real one. */
  storage: PhotoStorage;
  jobs: JobSender;
  /** Off, and without a key. */
  payments: PaymentProvider;
}

export interface TestWorld extends TestTools {
  /** Makes what the testers find there (D80). */
  filler: Filler;
}

export interface TestWorldOptions {
  database: DatabaseConfig;
  /** The real one. The folder is put in front here, so that nobody can forget it. */
  storage: PhotoStorage;
  appUrl: string;
  logger: Pick<FastifyBaseLogger, 'warn' | 'error'>;
  reportError: (error: unknown) => void;
}

/** Real people need the connections more, so one that nobody uses is gone soon. */
const IDLE_MS = 5_000;

/** Connects to nothing yet, so the API starts whatever is wrong with that database (R10 of D73). */
export function openTestWorld({
  database,
  storage,
  appUrl,
  logger,
  reportError,
}: TestWorldOptions): TestWorld & { stop: () => Promise<void> } {
  const applicationName = 'api-testing';
  const pool = createPool(database, {
    applicationName,
    idleTimeoutMs: IDLE_MS,
    onConnectionError: (code) => logger.warn({ code }, 'connection of the test world lost'),
  });
  const onQueueError = (code: string) => logger.error({ code }, 'queue error of the test world');
  // Its first job comes in a transaction of the pool, which has asked by then whether this is the right database.
  const jobs = createJobSender(database, onQueueError, { applicationName });
  const tools: TestTools = {
    pool,
    storage: inFolder(storage, TEST_FOLDER),
    jobs,
    payments: createPaymentsOff({ appUrl, plans: businessConfig.plans }),
  };
  const filler = createFiller(tools, { logger, reportError });
  return {
    ...tools,
    filler,
    stop: async () => {
      await filler.stop();
      await jobs.stop();
      await pool.end();
    },
  };
}

/**
 * When nobody has made its database yet or a migration has failed, testing is not possible at the moment. That is no fault
 * of a request, and everything else works.
 */
export const worldProblem = (error: unknown): unknown =>
  isDatabaseMissing(error) ? new ProviderUnavailableError('The test world', error) : error;
