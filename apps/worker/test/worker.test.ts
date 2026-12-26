import { createTestDatabase, sendTestJob, type TestDatabase } from '@app/db/testing';
import { startQueueWorker } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseStorage } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';

import { startWorker } from '../src/worker.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
});
afterAll(async () => {
  await database.drop();
});

const ignore = (): void => {};

async function jobById(id: string) {
  const [job] = await database.query('select state, output from pgboss.job where id = $1', [id]);
  return job;
}

it('runs the heartbeat job and puts it on a schedule', async () => {
  const worker = await startWorker({
    database: database.config,
    logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: false }),
    reportError: ignore,
    graders: [],
    notifiers: [],
    payments: createFakePayments().provider,
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  });
  const id = await sendTestJob(database, 'system.heartbeat', {});
  await expect.poll(() => jobById(id), { timeout: 8_000 }).toMatchObject({ state: 'completed' });
  expect(
    await database.query('select name, cron, timezone from pgboss.schedule order by name'),
  ).toEqual([
    { name: 'bids.tell', cron: '*/5 * * * *', timezone: 'UTC' },
    { name: 'certs.check', cron: '*/15 * * * *', timezone: 'UTC' },
    { name: 'deals.expire', cron: '* * * * *', timezone: 'UTC' },
    { name: 'follows.tell', cron: '41 * * * *', timezone: 'UTC' },
    { name: 'news.clean', cron: '19 9 * * *', timezone: 'UTC' },
    { name: 'news.send', cron: '* * * * *', timezone: 'UTC' },
    { name: 'payments.check', cron: '*/10 * * * *', timezone: 'UTC' },
    { name: 'photos.clean', cron: '*/5 * * * *', timezone: 'UTC' },
    { name: 'provider.check', cron: '23 * * * *', timezone: 'UTC' },
    { name: 'reports.find', cron: '17 * * * *', timezone: 'UTC' },
    { name: 'sales.advance', cron: '* * * * *', timezone: 'UTC' },
    { name: 'system.heartbeat', cron: '*/5 * * * *', timezone: 'UTC' },
  ]);
  await worker.stop(1_000);
}, 15_000);

it('reports the error of a failed job, and stores none of its details', async () => {
  const onJobError = vi.fn<(error: unknown, context: unknown) => void>();
  const worker = await startQueueWorker(database.config, {
    onQueueError: ignore,
    onQueueWarning: ignore,
    onJobError,
  });
  const error = Object.assign(new Error('SECRET message'), { detail: 'SECRET address' });
  await worker.handle('system.heartbeat', () => Promise.reject(error));
  const id = await sendTestJob(database, 'system.heartbeat', {});

  await expect.poll(() => jobById(id), { timeout: 8_000 }).toMatchObject({ state: 'failed' });
  expect(onJobError).toHaveBeenCalledExactlyOnceWith(error, {
    queue: 'system.heartbeat',
    jobId: id,
  });
  expect(JSON.stringify(await jobById(id))).not.toContain('SECRET');
  await worker.stop(1_000);
}, 15_000);

it('finishes a running job before it stops', async () => {
  const worker = await startQueueWorker(database.config, {
    onQueueError: ignore,
    onQueueWarning: ignore,
    onJobError: ignore,
  });
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await worker.handle('system.heartbeat', async () => {
    started.resolve();
    await finish.promise;
  });
  const id = await sendTestJob(database, 'system.heartbeat', {});
  await started.promise;

  const stopped = worker.stop(5_000);
  setTimeout(finish.resolve, 500); // after stop() has looked for running jobs
  await stopped;
  expect(await jobById(id)).toMatchObject({ state: 'completed' });
}, 15_000);
