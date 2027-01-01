import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import {
  createEmptyTestDatabase,
  createTestDatabase,
  sendTestJob,
  type TestDatabase,
} from '@app/db/testing';
import { startQueueWorker } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseStorage, type GraderProvider } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { Client } from 'pg';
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

const start = (
  { config }: Pick<TestDatabase, 'config'>,
  writeLog: (line: string) => void = ignore,
  graders: GraderProvider[] = [],
  tryAgainMs?: number,
) =>
  startWorker({
    ...(tryAgainMs === undefined ? {} : { tryAgainMs }),
    database: { ...config, poolMax: 20 },
    logger: createLogger(
      { service: 'worker', level: 'info', rawErrorMessages: false }, // as it is when deployed
      { write: writeLog },
    ),
    reportError: ignore,
    graders,
    notifiers: [],
    payments: createFakePayments().provider,
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  });

it('does not start on a database that is older than its code, says so, and lets go of it', async () => {
  const old = await createEmptyTestDatabase(inject('databaseServerUrl'));
  const log: string[] = [];
  await expect(start(old, (line) => log.push(line))).rejects.toMatchObject({
    name: 'DatabaseTooOld', // the title of the error report
  });
  expect(log).toEqual([expect.stringContaining('Run the migration first')]);
  const connected = `select from pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid()`;
  await expect.poll(() => old.query(connected)).toEqual([]);
  await old.drop();
});

it('does not start with a grader whose answers may not be saved, and says so', async () => {
  const lookUp = vi.fn<GraderProvider['lookUp']>();
  const log: string[] = [];
  await expect(
    start(database, (line) => log.push(line), [{ grader: 'PSA', lookUp }]),
  ).rejects.toMatchObject({ name: 'GraderNotAllowed' });
  expect(log).toEqual([expect.stringMatching(/No written permission .* PSA/)]);
  expect(await database.query('select name from pgboss.schedule')).toEqual([]);
  expect(lookUp).not.toHaveBeenCalled();
});

it('waits while its password is not there yet, and starts by itself after that', async () => {
  const user = `late_${randomUUID().slice(0, 8)}`;
  const url = new URL(database.owner.url);
  Object.assign(url, { username: user, password: user });
  const log: string[] = [];
  const starting = start(
    { config: { ...database.config, url: url.href } },
    (line) => log.push(line),
    [],
    100,
  );
  await expect.poll(() => log.length).toBeGreaterThan(1);
  expect(log[0]).toContain('28P01');
  await database.query(`create role ${user} superuser login password '${user}'`);
  await (await starting).stop(1_000);
  await expect
    .poll(() => database.query(`select from pg_stat_activity where usename = '${user}'`))
    .toEqual([]);
  await database.query(`drop role ${user}`);
});

it('runs the heartbeat job and puts it on a schedule', async () => {
  const worker = await start(database);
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
    { name: 'people.count', cron: '0 * * * *', timezone: 'UTC' },
    { name: 'photos.clean', cron: '*/5 * * * *', timezone: 'UTC' },
    { name: 'photos.cut', cron: '*/5 * * * *', timezone: 'UTC' },
    { name: 'provider.check', cron: '23 * * * *', timezone: 'UTC' },
    { name: 'reports.find', cron: '17 * * * *', timezone: 'UTC' },
    { name: 'sales.advance', cron: '* * * * *', timezone: 'UTC' },
    { name: 'system.heartbeat', cron: '* * * * *', timezone: 'UTC' },
  ]);
  await worker.stop(1_000);
});

it('leaves the connections to the API: five of its own and four for the queues at most', async () => {
  const worker = await start(database);
  const holder = new Client({ connectionString: database.owner.url });
  await holder.connect();
  // Every job that needs one of these now keeps its connection and waits.
  await holder.query(
    'begin; lock table app.users, app.sales, app.items, app.seller_accounts, app.webhook_events',
  );
  const id = '00000000-0000-4000-8000-000000000000';
  for (let i = 0; i < 5; i += 1) await sendTestJob(database, 'payments.step', { saleId: id });
  await sendTestJob(database, 'users.level', { userId: id });
  await sendTestJob(database, 'sellers.sync', { sellerId: id, what: 'plan' });
  await sendTestJob(database, 'provider.event', { eventId: id });
  await sendTestJob(database, 'listings.changed', { itemIds: [id] });

  const count = async (name: string) => {
    const [row] = await database.query(
      `select count(*)::int as n from pg_stat_activity
       where application_name like $1 and datname = current_database()`,
      [name],
    );
    return Number(row?.['n']);
  };
  const running = async () => {
    const jobs = `select from pgboss.job where state = 'active' and name <> 'system.heartbeat'`;
    return (await database.query(jobs)).length;
  };
  await expect.poll(running, { timeout: 8_000 }).toBeGreaterThan(5);
  await setTimeout(300); // more connections would come by now
  expect(await count('worker')).toBe(5);
  expect(await count('pgboss%')).toBeLessThanOrEqual(4);
  await holder.end();
  await worker.stop(5_000);
});

it('reports the error of a failed job, and stores none of its details', async () => {
  const onJobError = vi.fn<(error: unknown, context: unknown) => void>();
  const worker = await startQueueWorker(database.config, {
    onQueueError: ignore,
    onQueueWarning: ignore,
    onJobError,
  });
  // Not the heartbeat: its schedule adds another one with each new minute.
  const error = Object.assign(new Error('SECRET message'), { detail: 'SECRET address' });
  await worker.handle('news.clean', () => Promise.reject(error));
  const id = await sendTestJob(database, 'news.clean', {});

  await expect.poll(() => jobById(id), { timeout: 8_000 }).toMatchObject({ state: 'failed' });
  expect(onJobError).toHaveBeenCalledExactlyOnceWith(error, {
    queue: 'news.clean',
    jobId: id,
  });
  expect(JSON.stringify(await jobById(id))).not.toContain('SECRET');
  await worker.stop(1_000);
});

it('finishes a running job before it stops', async () => {
  const worker = await startQueueWorker(database.config, {
    onQueueError: ignore,
    onQueueWarning: ignore,
    onJobError: ignore,
  });
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await worker.handle('news.clean', async () => {
    started.resolve();
    await finish.promise;
  });
  const id = await sendTestJob(database, 'news.clean', {});
  await started.promise;

  const stopped = worker.stop(5_000);
  await setTimeout(500); // until stop() has looked for running jobs
  finish.resolve();
  await stopped;
  expect(await jobById(id)).toMatchObject({ state: 'completed' });
});
