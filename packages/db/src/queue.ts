import type { DatabaseConfig } from '@app/config';
import type { Client } from 'pg';
import { type Job, PgBoss, type QueueOptions } from 'pg-boss';

/** Every queue and what its jobs carry. Payloads are stored as plain JSON: put ids in them, nothing else. */
export interface JobPayloads {
  'system.heartbeat': Record<string, never>;
}
export type QueueName = keyof JobPayloads;

const queues: Record<QueueName, QueueOptions> = {
  'system.heartbeat': { retryLimit: 0 },
};

/** Creates or updates pg-boss's own tables and our queues. Part of the migration, so services never do it. */
export async function migrateQueues(client: Client): Promise<void> {
  const boss = new PgBoss({
    db: { executeSql: (text, values) => client.query(text, values) },
    supervise: false,
    schedule: false,
    registerInstance: false,
    openTelemetry: { enabled: false },
  });
  const errors: unknown[] = [];
  boss.on('error', (error) => errors.push(error));
  await boss.start();
  for (const [name, options] of Object.entries(queues)) {
    await boss.createQueue(name, options);
    await boss.updateQueue(name, options); // createQueue ignores the options of a queue that exists
  }
  await boss.stop({ graceful: false });
  if (errors.length > 0) throw errors[0];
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
): Promise<QueueWorker> {
  const boss = new PgBoss({
    connectionString: database.url,
    ssl: database.tls,
    max: database.poolMax,
    migrate: false,
    openTelemetry: { enabled: false },
  });
  // pg-boss emits plain objects that carry the detail of Postgres errors, and warnings with SQL values.
  boss.on('error', (event) => {
    const code: unknown = Reflect.get(event, 'code');
    hooks.onQueueError(typeof code === 'string' ? code : 'QUEUE_ERROR');
  });
  boss.on('warning', ({ data }) => {
    const type: unknown = Reflect.get(data, 'type');
    hooks.onQueueWarning(typeof type === 'string' ? type : 'unknown');
  });
  await boss.start();

  return {
    async handle(queue, run) {
      type Payload = JobPayloads[typeof queue];
      await boss.work(queue, { batchSize: 1 }, async (jobs: Job<Payload>[]) => {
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

function withoutDetails(error: unknown): Error {
  const safe = new Error('job failed, see the error report');
  safe.name = error instanceof Error ? error.name : 'NonError';
  delete safe.stack;
  return safe;
}
