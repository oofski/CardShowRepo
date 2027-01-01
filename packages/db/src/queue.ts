import { setTimeout } from 'node:timers/promises';

import type { DatabaseConfig } from '@app/config';
import { type Column, type SQL, sql } from 'drizzle-orm';
import type { Client } from 'pg';
import { type ConstructorOptions, fromDrizzle, type Job, PgBoss, type Queue } from 'pg-boss';

import type { Transaction } from './pool.ts';

/** Every queue and what its jobs carry. Payloads are stored as plain JSON: put ids in them, nothing else. */
export interface JobPayloads {
  'system.heartbeat': Record<string, never>;
  /** Asks graders about the certificates in the inventory. */
  'certs.check': Record<string, never>;
  /** Makes the pictures of a photo that was uploaded, or makes them again. */
  'photos.process': { photoId: string };
  /** Makes the picture of a card on white, for other stores. */
  'photos.white': { photoId: string };
  /** Deletes the files of photos that are gone. */
  'photos.remove': { photoIds: string[] };
  /** Cleans up after uploads that nobody finished. */
  'photos.clean': Record<string, never>;
  /** Finds out where the card is on pictures from before D82. */
  'photos.cut': Record<string, never>;
  /** Writes down which offers and holds are over. */
  'deals.expire': Record<string, never>;
  /** Asks the payment provider for what the state of a sale needs: a charge, a refund, a payout. */
  'payments.step': { saleId: string };
  /** Asks again for money that has not moved for a while. */
  'payments.check': Record<string, never>;
  /** Ends what a sale has waited for too long. */
  'sales.advance': Record<string, never>;
  /** Looks at what a webhook was about. */
  'provider.event': { eventId: string };
  /** Finds what no webhook has told us. */
  'provider.check': Record<string, never>;
  /** Copies the plan or the payouts of a seller from the payment provider. */
  'sellers.sync': { sellerId: string; what: 'plan' | 'payouts' };
  /** Makes the pictures of a photo for a dispute. */
  'evidence.process': { evidenceId: string };
  /** Works out the level of someone who has sold something. */
  'users.level': { userId: string };
  /** Tells sellers about the bids that show since the last full hour. */
  'bids.tell': Record<string, never>;
  /** Finds who looks for items that are published or cheaper now. */
  'listings.changed': { itemIds: string[] };
  /** Tells followers what a seller has published. */
  'follows.tell': Record<string, never>;
  /** Counts how many people watch an item, and how many want a card. */
  'people.count': Record<string, never>;
  /** Sends news to phones. */
  'news.send': Record<string, never>;
  /** The first message to a phone, so that its owner sees that it works. */
  'push.hello': { deviceId: string };
  /** Deletes old news. */
  'news.clean': Record<string, never>;
  /** Finds listings that an admin should look at. */
  'reports.find': Record<string, never>;
}
export type QueueName = keyof JobPayloads;

/** The policy of a queue that exists cannot change. */
const queues: Record<QueueName, Omit<Queue, 'name' | 'partition'>> = {
  'system.heartbeat': { retryLimit: 0 },
  // One at a time. The schedule repeats it, so a failure needs no retry.
  'certs.check': { policy: 'exclusive', retryLimit: 0 },
  // The tries last for about five minutes, so a short outage of the storage costs no photo. A worker that
  // dies in the middle blocks the photo for two minutes, and not for the usual fifteen.
  'photos.process': {
    retryLimit: 8,
    retryDelay: 5,
    retryDelayMax: 60,
    retryBackoff: true,
    expireInSeconds: 120,
  },
  // Somebody looks at the page and waits for it, for a minute at most.
  'photos.white': { retryLimit: 2, retryDelay: 5, expireInSeconds: 120 },
  // For days, because nobody else knows of these files once the photo is gone.
  'photos.remove': { retryLimit: 100, retryDelay: 60, retryDelayMax: 3_600, retryBackoff: true },
  'photos.clean': { policy: 'exclusive', retryLimit: 0 },
  'photos.cut': { policy: 'exclusive', retryLimit: 0 },
  'deals.expire': { policy: 'exclusive', retryLimit: 0 },
  // For hours, because an outage of the provider is not the fault of a buyer. payments.check finds the rest.
  'payments.step': {
    retryLimit: 20,
    retryDelay: 5,
    retryDelayMax: 600,
    retryBackoff: true,
    expireInSeconds: 120,
  },
  'payments.check': { policy: 'exclusive', retryLimit: 0 },
  'sales.advance': { policy: 'exclusive', retryLimit: 0 },
  'provider.event': { retryLimit: 20, retryDelay: 5, retryDelayMax: 3_600, retryBackoff: true },
  'provider.check': { policy: 'exclusive', retryLimit: 0 },
  'sellers.sync': { retryLimit: 10, retryDelay: 5, retryDelayMax: 3_600, retryBackoff: true },
  'evidence.process': {
    retryLimit: 8,
    retryDelay: 5,
    retryDelayMax: 60,
    retryBackoff: true,
    expireInSeconds: 120,
  },
  'users.level': { retryLimit: 10, retryDelay: 5, retryBackoff: true },
  'bids.tell': { policy: 'exclusive', retryLimit: 0 },
  'listings.changed': { retryLimit: 10, retryDelay: 5, retryDelayMax: 600, retryBackoff: true },
  'follows.tell': { policy: 'exclusive', retryLimit: 0 },
  'people.count': { policy: 'exclusive', retryLimit: 0 },
  'news.send': { policy: 'exclusive', retryLimit: 0 },
  'push.hello': { retryLimit: 2, retryDelay: 5, expireInSeconds: 60 },
  'news.clean': { policy: 'exclusive', retryLimit: 0 },
  'reports.find': { policy: 'exclusive', retryLimit: 0 },
};

/** Creates or updates pg-boss's own tables and our queues. Part of the migration, so services never do it. */
export async function migrateQueues(client: Client): Promise<void> {
  const boss = new PgBoss({
    db: { executeSql: (text, values) => client.query(text, values) },
    supervise: false,
    schedule: false,
    registerInstance: false,
    bamIntervalSeconds: 10, // the least it accepts
    openTelemetry: { enabled: false },
  });
  const errors: unknown[] = [];
  boss.on('error', (error) => errors.push(error));
  await boss.start();
  for (const [name, { policy, ...others }] of Object.entries(queues)) {
    const options = { ...others, notify: true }; // a new job wakes the workers, see startQueueWorker()
    await boss.createQueue(name, { ...options, ...(policy === undefined ? {} : { policy }) });
    await boss.updateQueue(name, options); // createQueue ignores the options of a queue that exists
    if ((await boss.getQueue(name))?.policy !== (policy ?? 'standard')) {
      throw new Error(`The queue ${name} has another policy. Give the new one another name`);
    }
  }
  await finishIndexBuilds(boss, errors);
  await boss.stop({ graceful: false });
  if (errors.length > 0) throw errors[0];
}

/**
 * A pg-boss upgrade builds its new indexes in the background, and stopping early would leave them out.
 * Stops waiting at the first new error. A build that failed in an earlier run is tried again.
 */
async function finishIndexBuilds(boss: PgBoss, errors: unknown[]): Promise<void> {
  const waitFor = new Set(['pending', 'in_progress', 'failed']);
  while (errors.length === 0) {
    const states = (await boss.getBamStatus()).map((row) => row.status);
    if (states.every((state) => state === 'completed')) return;
    // There is also a state 'rejected', which its types do not list and which it never tries again.
    if (!states.some((state) => waitFor.has(state))) {
      throw new Error('pg-boss refused to build an index, see the table pgboss.bam');
    }
    await setTimeout(100);
  }
}

/** For a database where little happens, and whose connections somebody else needs more (D73). */
export interface QueueOptions {
  /** What the connections are called in pg_stat_activity. */
  applicationName?: string;
  connections?: number;
  /** How long a queue that had nothing to do waits until it asks again. It is 2 seconds without this. */
  secondsBetween?: (queue: QueueName) => number;
}

/**
 * pg-boss has connections of its own, which do not ask where they are (DatabaseConfig.mustBe). So whoever starts one has to
 * have asked something over a pool before.
 */
function connectionOptions(database: DatabaseConfig, applicationName: string | undefined) {
  // pg-boss passes query_timeout on to its pool, but its types do not list it. Without it a connection
  // that goes silent stops a queue for good, and nothing in the log says so.
  const options: ConstructorOptions & { query_timeout: number } = {
    connectionString: database.url,
    ssl: database.tls,
    query_timeout: 60_000, // longer than pg-boss's own maintenance
    migrate: false,
    openTelemetry: { enabled: false },
    ...(applicationName !== undefined && { application_name: applicationName }),
  };
  return options;
}

/** Whether no job is waiting, running or about to be repeated for a row, by a field of its payload. */
export function hasNoJob<N extends QueueName>(
  queue: N,
  field: keyof JobPayloads[N] & string,
  id: Column,
): SQL {
  return sql`not exists (
    select 1 from pgboss.job
    where name = ${queue} and state in ('created', 'retry', 'active') and data ->> ${field} = ${id}::text
  )`;
}

export interface QueueHooks {
  /** A failure inside the queue itself, such as a lost database connection. Receives a code only. */
  onQueueError: (code: string) => void;
  onQueueWarning: (type: string) => void;
  /** A job threw. Receives the original error. */
  onJobError: (error: unknown, context: { queue: string; jobId: string }) => void;
}

export interface QueueWorker {
  handle<N extends QueueName>(
    queue: N,
    run: (payload: JobPayloads[N], signal: AbortSignal) => Promise<void>,
    /** How many jobs of this queue one worker does at the same time. */
    atOnce?: number,
  ): Promise<void>;
  /** Runs a job on a cron schedule, in UTC. */
  schedule(queue: QueueName, cron: string): Promise<void>;
  /** Waits for running jobs, up to timeoutMs. */
  stop(timeoutMs: number): Promise<void>;
}

/**
 * Delivery is at least once: a job can run again after a crash or a lost connection. Handlers must check
 * the state in the database first, and payment calls need an idempotency key.
 */
export async function startQueueWorker(
  database: DatabaseConfig,
  hooks: QueueHooks,
  {
    applicationName,
    // More make nothing faster, and a small database has few connections to give.
    connections = 2,
    secondsBetween,
  }: QueueOptions = {},
): Promise<QueueWorker> {
  // A connection more waits for news of new jobs. So each queue is only asked every 30 seconds in case one was missed, and
  // not every two: that alone would be 13 GB a month from a database that nobody uses, and the free plan of Supabase has 5.
  const boss = new PgBoss({
    ...connectionOptions(database, applicationName),
    max: connections,
    useListenNotify: true,
  });
  boss.on('error', (event) => hooks.onQueueError(codeOf(event)));
  // The data of a warning can hold the values of a query.
  boss.on('warning', ({ data }) => {
    const type: unknown = Reflect.get(data, 'type');
    hooks.onQueueWarning(typeof type === 'string' ? type : 'unknown');
  });
  await boss.start();

  return {
    async handle(queue, run, atOnce = 1) {
      type Payload = JobPayloads[typeof queue];
      // Without the second option it waits two seconds after every job, however many there are.
      const options = {
        batchSize: 1,
        burstWhenBatchFull: true,
        localConcurrency: atOnce,
        ...(secondsBetween !== undefined && { pollingIntervalSeconds: secondsBetween(queue) }),
      };
      await boss.work(queue, options, async (jobs: Job<Payload>[]) => {
        for (const job of jobs) {
          try {
            await run(job.data, job.signal);
          } catch (error) {
            hooks.onJobError(error, { queue, jobId: job.id });
            // pg-boss stores what we throw, including the row values in a Postgres error.
            throw withoutDetails(error);
          }
        }
      });
    },
    async schedule(queue, cron) {
      await boss.schedule(queue, cron, {}, { tz: 'UTC' });
    },
    async stop(timeoutMs) {
      await boss.stop({ graceful: true, timeout: timeoutMs });
    },
  };
}

export interface JobSender {
  /**
   * The job exists once the transaction is committed, and not when it is rolled back. A queue that has one job at a time
   * (policy: exclusive) keeps the one that is there.
   */
  send<N extends QueueName>(
    tx: Transaction,
    queue: N,
    payload: JobPayloads[N],
    /** The highest is first. Without one it is 0. */
    options?: { priority?: number },
  ): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Only sends: it neither runs jobs nor maintains the queues. It connects with the first job, so that the
 * API can start while the database is away.
 *
 * It has a connection of its own. send() is called in a transaction, which holds a connection of the main
 * pool. If starting needed another one from there, ten first jobs at once would wait for each other.
 */
export function createJobSender(
  database: DatabaseConfig,
  onQueueError: (code: string) => void,
  { applicationName }: Pick<QueueOptions, 'applicationName'> = {},
): JobSender {
  let running: Promise<PgBoss> | undefined;

  async function start(): Promise<PgBoss> {
    const boss = new PgBoss({
      ...connectionOptions(database, applicationName),
      max: 1,
      supervise: false,
      schedule: false,
      registerInstance: false,
    });
    // It reads the list of queues again every minute. Without a listener a failure ends the process.
    boss.on('error', (event) => onQueueError(codeOf(event)));
    await boss.start();
    return boss;
  }

  return {
    async send(tx, queue, payload, options) {
      running ??= start();
      let boss: PgBoss;
      try {
        boss = await running;
      } catch (error) {
        running = undefined; // the next job tries again
        throw error;
      }
      const id = await boss.send(queue, payload, { ...options, db: fromDrizzle(tx, sql) });
      if (id === null && queues[queue].policy !== 'exclusive') {
        throw new Error(`The queue ${queue} did not take the job`);
      }
    },
    async stop() {
      const boss = await running?.catch(() => undefined);
      await boss?.stop({ graceful: false });
    },
  };
}

/** pg-boss emits plain objects that carry the detail of Postgres errors. */
function codeOf(event: object): string {
  const code: unknown = Reflect.get(event, 'code');
  return typeof code === 'string' ? code : 'QUEUE_ERROR';
}

function withoutDetails(error: unknown): Error {
  const safe = new Error('job failed, see the error report');
  safe.name = error instanceof Error ? error.name : 'NonError';
  delete safe.stack;
  return safe;
}
